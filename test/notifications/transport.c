#include "desktop-notifications-api.h"
#include <gio/gio.h>

#define NAME "org.freedesktop.Notifications"
#define PATH "/org/freedesktop/Notifications"

static const char spec[] =
    "<node><interface name='" NAME "'>"
    "<method name='Notify'><arg type='s'/><arg type='u'/><arg type='s'/><arg type='s'/>"
    "<arg type='s'/><arg type='as'/><arg type='a{sv}'/><arg type='i'/><arg direction='out' type='u'/></method>"
    "<method name='GetCapabilities'><arg direction='out' type='as'/></method>"
    "<method name='CloseNotification'><arg type='u'/></method>"
    "</interface></node>";

typedef struct {
  GDBusConnection *bus;
  guint registration;
  guint32 id, sent, closed, last_closed;
} peer;

static peer a, b, stranger;
static GThread *main_thread, *worker;
static GAsyncQueue *events;
static desktop_notifications *client;
static gboolean rotate, rotate_at_caps, hold_close, hold_send;
static GDBusMethodInvocation *held;

static void change_owner(peer *p, gboolean acquire) {
  GVariant *args = acquire ? g_variant_new("(su)", NAME, 4u) : g_variant_new("(s)", NAME);
  g_autoptr(GVariant) reply = g_dbus_connection_call_sync(p->bus, "org.freedesktop.DBus", "/org/freedesktop/DBus",
      "org.freedesktop.DBus", acquire ? "RequestName" : "ReleaseName", args, G_VARIANT_TYPE("(u)"),
      G_DBUS_CALL_FLAGS_NO_AUTO_START, 1500, NULL, NULL);
  g_assert_nonnull(reply);
  guint32 result;
  g_variant_get(reply, "(u)", &result);
  g_assert_cmpuint(result, ==, 1);
}

static void method(GDBusConnection *bus, const char *sender, const char *path, const char *interface,
                   const char *member, GVariant *args, GDBusMethodInvocation *invocation, gpointer user) {
  peer *p = user;
  g_assert_true(g_thread_self() == main_thread && p->bus == bus && g_dbus_is_unique_name(sender));
  g_assert_cmpstr(path, ==, PATH);
  g_assert_cmpstr(interface, ==, NAME);
  if (g_str_equal(member, "GetCapabilities")) {
    if (rotate_at_caps && p == &a) {
      change_owner(&a, FALSE);
      change_owner(&b, TRUE);
    }
    const char *caps[] = {"body", "actions", NULL};
    g_dbus_method_invocation_return_value(invocation, g_variant_new("(^as)", caps));
  } else if (g_str_equal(member, "Notify")) {
    const char *body;
    g_variant_get_child(args, 4, "&s", &body);
    g_assert_cmpstr(body, ==, "A <b> & B");
    ++p->sent;
    if (rotate && p == &a && p->sent == 2) {
      change_owner(&a, FALSE);
      change_owner(&b, TRUE);
    }
    if (hold_send)
      held = invocation;
    else
      g_dbus_method_invocation_return_value(invocation, g_variant_new("(u)", ++p->id));
  } else {
    g_assert_cmpstr(member, ==, "CloseNotification");
    ++p->closed;
    g_variant_get(args, "(u)", &p->last_closed);
    if (hold_close)
      held = invocation;
    else
      g_dbus_method_invocation_return_value(invocation, NULL);
  }
}

static void on_notice(void *user, uint64_t ticket, desktop_notice_event event) {
  g_assert_true(user == events && g_thread_self() != main_thread);
  g_assert_false(g_main_context_is_owner(g_main_context_default()));
  if (!worker)
    worker = g_thread_self();
  g_assert_true(g_thread_self() == worker);
  g_async_queue_push(events, GUINT_TO_POINTER(ticket * 10 + event));
}

static void dispatch(gint64 deadline) {
  g_assert_cmpint(g_get_monotonic_time(), <, deadline);
  if (!g_main_context_iteration(NULL, FALSE))
    g_usleep(1000);
}

static guint next_ticket(desktop_notice_event event, int seconds) {
  gint64 deadline = g_get_monotonic_time() + seconds * G_TIME_SPAN_SECOND;
  gpointer next;
  while (!(next = g_async_queue_try_pop(events)))
    dispatch(deadline);
  g_assert_cmpuint(GPOINTER_TO_UINT(next) % 10, ==, event);
  return GPOINTER_TO_UINT(next) / 10;
}

static void expect(guint ticket, desktop_notice_event event) {
  g_assert_cmpuint(next_ticket(event, 4), ==, ticket);
}

static void send_notice(guint ticket) {
  g_assert_cmpint(desktop_notifications_send(client, ticket, "Fixture", "Title", "A <b> & B"), ==, 0);
}

static void emit(peer *p, const char *signal, GVariant *value) {
  g_assert_true(g_dbus_connection_emit_signal(p->bus, NULL, PATH, NAME, signal, value, NULL));
  g_assert_true(g_dbus_connection_flush_sync(p->bus, NULL, NULL));
}

static void unblock(void) {
  g_assert_nonnull(held);
  g_dbus_method_invocation_return_dbus_error(held, "org.freedesktop.DBus.Error.NoReply", "Fixture released");
  held = NULL;
}

int main(void) {
  g_test_dbus_unset();
  g_autoptr(GTestDBus) session = g_test_dbus_new(G_TEST_DBUS_NONE);
  g_test_dbus_up(session);
  const char *address = g_test_dbus_get_bus_address(session);
  g_assert_nonnull(address);
  g_assert_cmpstr(address, ==, g_getenv("DBUS_SESSION_BUS_ADDRESS"));
  main_thread = g_thread_self();
  events = g_async_queue_new();
  g_autoptr(GDBusNodeInfo) node = g_dbus_node_info_new_for_xml(spec, NULL);
  const GDBusInterfaceVTable vtable = {.method_call = method};
  peer *peers[] = {&a, &b, &stranger};
  for (size_t i = 0; i < G_N_ELEMENTS(peers); ++i) {
    peer *p = peers[i];
    p->bus = g_dbus_connection_new_for_address_sync(address, G_DBUS_CONNECTION_FLAGS_AUTHENTICATION_CLIENT |
        G_DBUS_CONNECTION_FLAGS_MESSAGE_BUS_CONNECTION, NULL, NULL, NULL);
    g_assert_nonnull(p->bus);
    g_dbus_connection_set_exit_on_close(p->bus, FALSE);
    p->registration = g_dbus_connection_register_object(p->bus, PATH, node->interfaces[0], &vtable, p, NULL, NULL);
    g_assert_cmpuint(p->registration, >, 0);
  }
  client = desktop_notifications_create(on_notice, events);
  g_assert_nonnull(client);
  g_assert_cmpint(desktop_notifications_send(client, 0, "App", "Title", "Body"), !=, 0);
  g_assert_cmpint(desktop_notifications_send(client, 1, "App", "Title", "\xff"), !=, 0);
  send_notice(1);
  expect(1, DESKTOP_NOTICE_FAILED);
  change_owner(&a, TRUE);
  send_notice(2);
  expect(2, DESKTOP_NOTICE_ACCEPTED);
  change_owner(&a, FALSE);
  expect(2, DESKTOP_NOTICE_FAILED);
  change_owner(&b, TRUE);
  send_notice(3);
  expect(3, DESKTOP_NOTICE_ACCEPTED);
  g_assert_cmpuint(a.id, ==, b.id);
  emit(&stranger, "ActionInvoked", g_variant_new("(us)", b.id, "default"));
  emit(&a, "NotificationClosed", g_variant_new("(uu)", b.id, 2u));
  emit(&b, "ActionInvoked", g_variant_new("(us)", b.id, "other"));
  send_notice(4);
  expect(4, DESKTOP_NOTICE_ACCEPTED);
  emit(&b, "ActionInvoked", g_variant_new("(us)", 1u, "default"));
  expect(3, DESKTOP_NOTICE_ACTIVATED);
  emit(&b, "NotificationClosed", g_variant_new("(uu)", 1u, 2u));
  emit(&b, "NotificationClosed", g_variant_new("(uu)", 2u, 2u));
  expect(4, DESKTOP_NOTICE_CLOSED);
  change_owner(&b, FALSE);
  change_owner(&a, TRUE);
  rotate = TRUE;
  a.sent = b.sent = 0;
  for (guint i = 5; i < 21; ++i)
    send_notice(i);
  expect(5, DESKTOP_NOTICE_ACCEPTED);
  expect(6, DESKTOP_NOTICE_ACCEPTED);
  guint first = next_ticket(DESKTOP_NOTICE_FAILED, 4);
  g_assert_true(first == 5 || first == 6);
  expect(first == 5 ? 6 : 5, DESKTOP_NOTICE_FAILED);
  for (guint i = 7; i < 21; ++i)
    expect(i, DESKTOP_NOTICE_ACCEPTED);
  g_assert_cmpuint(a.sent, ==, 2);
  g_assert_cmpuint(b.sent, ==, 14);
  for (guint i = 7; i < 21; ++i) {
    g_assert_cmpint(desktop_notifications_remove(client, i), ==, 0);
    expect(i, DESKTOP_NOTICE_CLOSED);
    g_assert_cmpuint(b.last_closed, ==, i - 4);
  }
  g_assert_cmpuint(a.closed, ==, 0);
  g_assert_cmpuint(b.closed, ==, 14);
  g_print("NOTIFY_ROTATION_OK\n");
  hold_close = TRUE;
  send_notice(21);
  expect(21, DESKTOP_NOTICE_ACCEPTED);
  g_assert_cmpint(desktop_notifications_remove(client, 21), ==, 0);
  expect(21, DESKTOP_NOTICE_CLOSED);
  unblock();
  hold_close = FALSE;
  guint32 before = b.sent;
  change_owner(&b, FALSE);
  change_owner(&a, TRUE);
  rotate_at_caps = TRUE;
  send_notice(22);
  expect(22, DESKTOP_NOTICE_FAILED);
  g_assert_cmpuint(a.sent, ==, 2);
  g_assert_cmpuint(b.sent, ==, before);
  send_notice(23);
  expect(23, DESKTOP_NOTICE_ACCEPTED);
  gint64 accepted = g_get_monotonic_time();
  g_assert_cmpuint(next_ticket(DESKTOP_NOTICE_CLOSED, 20), ==, 23);
  g_assert_cmpint(g_get_monotonic_time() - accepted, >=, 10 * G_TIME_SPAN_SECOND);
  g_assert_cmpuint(b.last_closed, ==, b.id);
  emit(&b, "ActionInvoked", g_variant_new("(us)", b.id, "default"));
  hold_send = TRUE;
  send_notice(24);
  gint64 deadline = g_get_monotonic_time() + 2 * G_TIME_SPAN_SECOND;
  while (!held)
    dispatch(deadline);
  g_assert_cmpint(desktop_notifications_remove(client, 24), ==, 0);
  gint64 start = g_get_monotonic_time();
  desktop_notifications_close(client);
  g_assert_cmpint(g_get_monotonic_time() - start, <, 1500 * G_TIME_SPAN_MILLISECOND);
  unblock();
  emit(&stranger, "ActionInvoked", g_variant_new("(us)", 1u, "default"));
  hold_send = FALSE;
  worker = NULL;
  client = desktop_notifications_create(on_notice, events);
  g_assert_nonnull(client);
  send_notice(25);
  expect(25, DESKTOP_NOTICE_ACCEPTED);
  g_test_dbus_stop(session);
  expect(25, DESKTOP_NOTICE_FAILED);
  send_notice(26);
  expect(26, DESKTOP_NOTICE_FAILED);
  desktop_notifications_close(client);
  for (size_t i = 0; i < G_N_ELEMENTS(peers); ++i) {
    peer *p = peers[i];
    g_assert_true(g_dbus_connection_unregister_object(p->bus, p->registration));
    g_dbus_connection_close_sync(p->bus, NULL, NULL);
    g_object_unref(p->bus);
  }
  while (g_main_context_iteration(NULL, FALSE)) {}
  g_assert_null(g_async_queue_try_pop(events));
  g_async_queue_unref(events);
  g_test_dbus_down(session);
  g_print("NOTIFY_NATIVE_TRANSPORT_OK\n");
  return 0;
}
