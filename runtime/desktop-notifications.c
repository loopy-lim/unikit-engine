#define _POSIX_C_SOURCE 200809L
#include "desktop-notifications-api.h"
#include <gio/gio.h>
#include <string.h>

#define NOTIFICATIONS "org.freedesktop.Notifications"
#define NOTICE_PATH "/org/freedesktop/Notifications"
#define MAX_LIVE 16
#define MAX_QUEUED 64
#define EXPIRE_MS 10000
#define CLOSE_MS 500

typedef struct {
  uint64_t ticket;
  char *app, *title, *body;
} request;

typedef struct {
  desktop_notifications *service;
  uint64_t ticket;
  guint32 id;
  GSource *expiry;
} notice;

struct desktop_notifications {
  desktop_notice_callback callback;
  void *user;
  GMainContext *context;
  GMainLoop *loop;
  GThread *thread;
  GCancellable *cancel;
  GAsyncQueue *requests;
  char *address;
  GDBusConnection *conn;
  gulong disconnected;
  guint owners, signals;
  char *owner;
  gboolean escape;
  notice live[MAX_LIVE];
};

static void release_request(gpointer data) {
  request *item = data;
  g_free(item->app);
  g_free(item->title);
  g_free(item->body);
  g_free(item);
}

static void report(desktop_notifications *s, uint64_t ticket, desktop_notice_event event) {
  if (!g_cancellable_is_cancelled(s->cancel))
    s->callback(s->user, ticket, event);
}

static void finish(notice *slot, desktop_notice_event event) {
  if (!slot->ticket)
    return;
  uint64_t ticket = slot->ticket;
  slot->ticket = 0;
  g_source_destroy(slot->expiry);
  g_clear_pointer(&slot->expiry, g_source_unref);
  report(slot->service, ticket, event);
}

static void forget_owner(desktop_notifications *s) {
  if (s->signals)
    g_dbus_connection_signal_unsubscribe(s->conn, s->signals);
  s->signals = 0;
  g_clear_pointer(&s->owner, g_free);
  for (size_t i = 0; i < MAX_LIVE; ++i)
    finish(&s->live[i], DESKTOP_NOTICE_FAILED);
}

static void disconnect_bus(desktop_notifications *s) {
  if (!s->conn)
    return;
  forget_owner(s);
  g_dbus_connection_signal_unsubscribe(s->conn, s->owners);
  g_signal_handler_disconnect(s->conn, s->disconnected);
  g_clear_object(&s->conn);
}

static void on_disconnect(GDBusConnection *conn, gboolean vanished, GError *error, gpointer data) {
  (void)vanished;
  (void)error;
  desktop_notifications *s = data;
  if (s->conn == conn)
    disconnect_bus(s);
}

static void on_signal(GDBusConnection *conn, const char *sender, const char *path, const char *interface,
                      const char *member, GVariant *params, gpointer data) {
  desktop_notifications *s = data;
  if (conn != s->conn || !s->owner || g_cancellable_is_cancelled(s->cancel))
    return;
  if (g_str_equal(sender, "org.freedesktop.DBus") && g_str_equal(interface, "org.freedesktop.DBus") &&
      g_str_equal(path, "/org/freedesktop/DBus") && g_str_equal(member, "NameOwnerChanged") &&
      g_variant_is_of_type(params, G_VARIANT_TYPE("(sss)"))) {
    const char *name, *old, *current;
    g_variant_get(params, "(&s&s&s)", &name, &old, &current);
    if (g_str_equal(name, NOTIFICATIONS) && g_str_equal(old, s->owner) && !g_str_equal(current, s->owner))
      forget_owner(s);
    return;
  }
  if (!g_str_equal(sender, s->owner) || !g_str_equal(path, NOTICE_PATH) || !g_str_equal(interface, NOTIFICATIONS))
    return;
  guint32 id;
  desktop_notice_event event;
  if (g_str_equal(member, "ActionInvoked") && g_variant_is_of_type(params, G_VARIANT_TYPE("(us)"))) {
    const char *key;
    g_variant_get(params, "(u&s)", &id, &key);
    if (!g_str_equal(key, "default"))
      return;
    event = DESKTOP_NOTICE_ACTIVATED;
  } else if (g_str_equal(member, "NotificationClosed") && g_variant_is_of_type(params, G_VARIANT_TYPE("(uu)"))) {
    g_variant_get_child(params, 0, "u", &id);
    event = DESKTOP_NOTICE_CLOSED;
  } else {
    return;
  }
  for (size_t i = 0; i < MAX_LIVE; ++i)
    if (s->live[i].ticket && s->live[i].id == id)
      finish(&s->live[i], event);
}

static GVariant *call(desktop_notifications *s, const char *method, GVariant *params, const GVariantType *reply,
                      int timeout, GCancellable *cancel) {
  return g_dbus_connection_call_sync(s->conn, s->owner, NOTICE_PATH, NOTIFICATIONS, method, params,
                                     reply, G_DBUS_CALL_FLAGS_NO_AUTO_START, timeout, cancel, NULL);
}

static char *resolve_owner(desktop_notifications *s) {
  g_autoptr(GVariant) result = g_dbus_connection_call_sync(s->conn, "org.freedesktop.DBus", "/org/freedesktop/DBus",
      "org.freedesktop.DBus", "GetNameOwner", g_variant_new("(s)", NOTIFICATIONS), G_VARIANT_TYPE("(s)"),
      G_DBUS_CALL_FLAGS_NO_AUTO_START, 1500, s->cancel, NULL);
  if (!result)
    return NULL;
  const char *owner;
  g_variant_get(result, "(&s)", &owner);
  return g_dbus_is_unique_name(owner) ? g_strdup(owner) : NULL;
}

static gboolean connect_owner(desktop_notifications *s) {
  if (s->conn && g_dbus_connection_is_closed(s->conn))
    disconnect_bus(s);
  if (!s->conn) {
    if (!s->address)
      return FALSE;
    s->conn = g_dbus_connection_new_for_address_sync(s->address,
        G_DBUS_CONNECTION_FLAGS_AUTHENTICATION_CLIENT | G_DBUS_CONNECTION_FLAGS_MESSAGE_BUS_CONNECTION,
        NULL, s->cancel, NULL);
    if (!s->conn)
      return FALSE;
    g_dbus_connection_set_exit_on_close(s->conn, FALSE);
    s->disconnected = g_signal_connect(s->conn, "closed", G_CALLBACK(on_disconnect), s);
    s->owners = g_dbus_connection_signal_subscribe(s->conn, "org.freedesktop.DBus", "org.freedesktop.DBus",
        "NameOwnerChanged", "/org/freedesktop/DBus", NOTIFICATIONS, G_DBUS_SIGNAL_FLAGS_NONE, on_signal, s, NULL);
  }
  g_autofree char *owner = resolve_owner(s);
  if (!owner)
    return FALSE;
  if (g_strcmp0(owner, s->owner) == 0)
    return TRUE;
  forget_owner(s);
  s->owner = g_steal_pointer(&owner);
  s->signals = g_dbus_connection_signal_subscribe(s->conn, s->owner, NOTIFICATIONS, NULL, NOTICE_PATH,
      NULL, G_DBUS_SIGNAL_FLAGS_NONE, on_signal, s, NULL);
  g_autoptr(GVariant) caps = call(s, "GetCapabilities", NULL, G_VARIANT_TYPE("(as)"), 1500, s->cancel);
  s->escape = caps == NULL;
  if (caps) {
    g_autoptr(GVariant) list = g_variant_get_child_value(caps, 0);
    GVariantIter iter;
    g_variant_iter_init(&iter, list);
    const char *cap;
    while (g_variant_iter_next(&iter, "&s", &cap))
      if (g_str_equal(cap, "body-markup") || g_str_equal(cap, "body-hyperlinks") || g_str_equal(cap, "body-images"))
        s->escape = TRUE;
  }
  owner = resolve_owner(s);
  if (g_strcmp0(owner, s->owner) == 0)
    return TRUE;
  forget_owner(s);
  return FALSE;
}

static void close_notice(notice *slot, int timeout, GCancellable *cancel) {
  g_autoptr(GVariant) reply = call(slot->service, "CloseNotification", g_variant_new("(u)", slot->id),
                                  G_VARIANT_TYPE_UNIT, timeout, cancel);
  if (!cancel || !g_cancellable_is_cancelled(cancel))
    finish(slot, DESKTOP_NOTICE_CLOSED);
}

static gboolean expired(gpointer data) {
  notice *slot = data;
  close_notice(slot, CLOSE_MS, slot->service->cancel);
  return G_SOURCE_REMOVE;
}

static gboolean send_notice(desktop_notifications *s, const request *item) {
  if (!connect_owner(s))
    return FALSE;
  notice *slot = NULL;
  for (size_t i = 0; i < MAX_LIVE; ++i) {
    if (s->live[i].ticket == item->ticket)
      return TRUE;
    if (!s->live[i].ticket)
      slot = &s->live[i];
  }
  if (!slot)
    return FALSE;
  const char *actions[] = {"default", "Open", NULL};
  GVariantBuilder hints;
  g_variant_builder_init(&hints, G_VARIANT_TYPE_VARDICT);
  g_variant_builder_add(&hints, "{sv}", "transient", g_variant_new_boolean(TRUE));
  g_variant_builder_add(&hints, "{sv}", "suppress-sound", g_variant_new_boolean(TRUE));
  g_autofree char *escaped = s->escape ? g_markup_escape_text(item->body, -1) : NULL;
  GVariant *args = g_variant_new("(susss^asa{sv}i)", item->app, 0u, "", item->title,
                                 escaped ? escaped : item->body, actions, &hints, EXPIRE_MS);
  g_autoptr(GVariant) reply = call(s, "Notify", args, G_VARIANT_TYPE("(u)"), 3000, s->cancel);
  if (!reply)
    return FALSE;
  guint32 id;
  g_variant_get(reply, "(u)", &id);
  if (!id)
    return FALSE;
  for (size_t i = 0; i < MAX_LIVE; ++i)
    if (s->live[i].ticket && s->live[i].id == id)
      return FALSE;
  *slot = (notice){s, item->ticket, id, g_timeout_source_new(EXPIRE_MS + 5000)};
  g_source_set_callback(slot->expiry, expired, slot, NULL);
  g_source_attach(slot->expiry, s->context);
  report(s, slot->ticket, DESKTOP_NOTICE_ACCEPTED);
  return TRUE;
}

static gboolean process_request(gpointer data) {
  desktop_notifications *s = data;
  if (g_cancellable_is_cancelled(s->cancel))
    return G_SOURCE_REMOVE;
  request *item = g_async_queue_try_pop(s->requests);
  if (item->app) {
    if (!send_notice(s, item))
      report(s, item->ticket, DESKTOP_NOTICE_FAILED);
  } else {
    for (size_t i = 0; i < MAX_LIVE; ++i)
      if (s->live[i].ticket == item->ticket)
        close_notice(&s->live[i], CLOSE_MS, s->cancel);
  }
  release_request(item);
  return G_SOURCE_REMOVE;
}

static gboolean quit(gpointer data) {
  desktop_notifications *s = data;
  gint64 deadline = g_get_monotonic_time() + CLOSE_MS * 1000;
  for (size_t i = 0; i < MAX_LIVE; ++i) {
    gint64 remaining = deadline - g_get_monotonic_time();
    if (remaining <= 0)
      break;
    if (s->live[i].ticket)
      close_notice(&s->live[i], (int)((remaining + 999) / 1000), NULL);
  }
  g_main_loop_quit(s->loop);
  return G_SOURCE_REMOVE;
}

static void post(desktop_notifications *s, GSourceFunc task, int priority) {
  GSource *source = g_idle_source_new();
  g_source_set_priority(source, priority);
  g_source_set_callback(source, task, s, NULL);
  g_source_attach(source, s->context);
  g_source_unref(source);
}

static gpointer run_worker(gpointer data) {
  desktop_notifications *s = data;
  g_main_context_push_thread_default(s->context);
  g_main_loop_run(s->loop);
  disconnect_bus(s);
  while (g_main_context_iteration(s->context, FALSE)) {}
  g_main_context_pop_thread_default(s->context);
  return NULL;
}

void desktop_notifications_close(desktop_notifications *s) {
  if (!s)
    return;
  if (s->thread) {
    g_cancellable_cancel(s->cancel);
    post(s, quit, G_PRIORITY_HIGH);
    g_thread_join(s->thread);
  }
  g_async_queue_unref(s->requests);
  g_object_unref(s->cancel);
  g_main_loop_unref(s->loop);
  g_main_context_unref(s->context);
  g_free(s->address);
  g_free(s);
}

desktop_notifications *desktop_notifications_create(desktop_notice_callback callback, void *user) {
  if (!callback)
    return NULL;
  desktop_notifications *s = g_new0(desktop_notifications, 1);
  s->callback = callback;
  s->user = user;
  const char *address = g_getenv("DBUS_SESSION_BUS_ADDRESS");
  if (address && g_str_has_prefix(address, "unix:") && !strchr(address, ';') && g_dbus_is_address(address))
    s->address = g_strdup(address);
  s->context = g_main_context_new();
  s->loop = g_main_loop_new(s->context, FALSE);
  s->cancel = g_cancellable_new();
  s->requests = g_async_queue_new_full(release_request);
  s->thread = g_thread_try_new("notifications", run_worker, s, NULL);
  if (!s->thread) {
    desktop_notifications_close(s);
    return NULL;
  }
  return s;
}

static gboolean valid(const char *text, size_t limit) {
  return text && strnlen(text, limit + 1) <= limit && g_utf8_validate(text, -1, NULL);
}

static int enqueue(desktop_notifications *s, uint64_t ticket, const char *app, const char *title, const char *body) {
  if (!s || !ticket || g_async_queue_length(s->requests) >= MAX_QUEUED)
    return -1;
  request *item = g_new(request, 1);
  *item = (request){ticket, g_strdup(app), g_strdup(title), g_strdup(body)};
  g_async_queue_push(s->requests, item);
  post(s, process_request, G_PRIORITY_DEFAULT_IDLE);
  return 0;
}

int desktop_notifications_send(desktop_notifications *s, uint64_t ticket, const char *app,
                               const char *title, const char *body) {
  if (!valid(app, 128) || !valid(title, 512) || !valid(body, 4096))
    return -1;
  return enqueue(s, ticket, app, title, body);
}

int desktop_notifications_remove(desktop_notifications *s, uint64_t ticket) {
  return enqueue(s, ticket, NULL, NULL, NULL);
}
