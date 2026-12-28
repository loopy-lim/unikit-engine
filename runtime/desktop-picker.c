#define _GNU_SOURCE
#include "desktop-picker-api.h"
#include <errno.h>
#include <fcntl.h>
#include <gio/gio.h>
#include <glib.h>
#include <glib/gstdio.h>
#include <linux/openat2.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#define PICKER_MAX_FILES 1024
#define PICKER_OPEN_TIMEOUT_MS 25000
#define PICKER_CLOSE_TIMEOUT_MS 500
#define PICKER_COPY_LIMIT (16 * 1024 * 1024)

typedef struct {
  char *uri;
  char *name;
  int fd;
  struct stat stamp;
} copy_source;

typedef struct {
  char parent[sizeof("wayland:") + 255];
  uint64_t ticket;
  copy_source *source;
  desktop_picker_mode mode;
  char **mime_types;
  size_t mime_count;
  desktop_picker_callback callback;
  void *user;
  char *request_path;
  guint response_sub;
  gboolean open_sent;
} picker_request;

struct desktop_picker {
  desktop_picker_export_fn export_parent;
  desktop_picker_release_fn release_parent;
  GMainContext *context;
  GMainLoop *loop;
  GThread *thread;
  GDBusConnection *conn;
  gulong closed_handler;
  picker_request *active;
  GCancellable *cancellable;
  gint closing;
  guint owner_sub;
  guint32 seq;
};

typedef struct {
  desktop_picker *picker;
  picker_request *request;
} start_dispatch;

typedef struct {
  char *uri;
  char *name;
  char *mime_type;
  int64_t size;
  int has_size;
} owned_file;

static void free_request(desktop_picker *picker, picker_request *req) {
  if (!req)
    return;
  if (req->ticket)
    picker->release_parent(req->ticket);
  if (req->response_sub && picker && picker->conn) {
    g_dbus_connection_signal_unsubscribe(picker->conn, req->response_sub);
    req->response_sub = 0;
  }
  if (req->mime_types) {
    for (size_t i = 0; i < req->mime_count; ++i)
      g_free(req->mime_types[i]);
    g_free(req->mime_types);
  }
  if (req->source) {
    g_clear_fd(&req->source->fd, NULL);
    g_free(req->source->name);
    g_free(req->source->uri);
    g_free(req->source);
  }
  g_free(req->request_path);
  g_free(req);
}

static void free_owned_files(owned_file *items, size_t count) {
  if (!items)
    return;
  for (size_t i = 0; i < count; ++i) {
    g_free(items[i].uri);
    g_free(items[i].name);
    g_free(items[i].mime_type);
  }
  g_free(items);
}

static void complete_active(desktop_picker *picker, desktop_picker_status status,
                            const char *message, const desktop_picker_file *files,
                            size_t file_count) {
  picker_request *req = picker->active;
  if (!req)
    return;
  picker->active = NULL;
  if (req->response_sub && picker->conn) {
    g_dbus_connection_signal_unsubscribe(picker->conn, req->response_sub);
    req->response_sub = 0;
  }
  if (!g_atomic_int_get(&picker->closing) && req->callback) {
    desktop_picker_result res = {
        .status = status,
        .message = message,
        .files = files,
        .file_count = file_count,
    };
    req->callback(req->user, &res);
  }
  free_request(picker, req);
}

static gboolean has_control_chars(const char *s) {
  for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
    if (*p < 0x20 || *p == 0x7F)
      return TRUE;
  }
  return FALSE;
}

static char *local_path(const char *raw_uri) {
  if (!raw_uri || !g_str_has_prefix(raw_uri, "file:///") || strlen(raw_uri) > 16384 ||
      has_control_chars(raw_uri) || strpbrk(raw_uri, "?#"))
    return NULL;
  g_autofree char *hostname = NULL;
  g_autofree char *path = g_filename_from_uri(raw_uri, &hostname, NULL);
  if (!path || (hostname && *hostname) || path[0] != '/' || has_control_chars(path) ||
      strstr(path, "/../") || g_str_has_suffix(path, "/.."))
    return NULL;
  return g_steal_pointer(&path);
}

static int pin_path(const char *path, int flags) {
  const struct open_how how = {.flags = O_PATH | O_CLOEXEC | flags, .resolve = RESOLVE_NO_SYMLINKS};
  return (int)syscall(SYS_openat2, AT_FDCWD, path, &how, sizeof(how));
}

static gboolean prepare_copy(copy_source *source) {
  g_autofree char *path = local_path(source->uri);
  if (!path || !g_utf8_validate(path, -1, NULL))
    return FALSE;
  source->fd = pin_path(path, 0);
  if (source->fd < 0 || fstat(source->fd, &source->stamp) || !S_ISREG(source->stamp.st_mode) ||
      source->stamp.st_size < 0 || source->stamp.st_size > PICKER_COPY_LIMIT)
    return FALSE;
  source->name = g_path_get_basename(path);
  return TRUE;
}

static gboolean unchanged(int fd, const struct stat *stamp) {
  struct stat now;
  return !fstat(fd, &now) && now.st_dev == stamp->st_dev && now.st_ino == stamp->st_ino &&
         now.st_size == stamp->st_size && now.st_mtim.tv_sec == stamp->st_mtim.tv_sec &&
         now.st_mtim.tv_nsec == stamp->st_mtim.tv_nsec && now.st_ctim.tv_sec == stamp->st_ctim.tv_sec &&
         now.st_ctim.tv_nsec == stamp->st_ctim.tv_nsec;
}

static gboolean same_paths(const copy_source *source, int dir, const char *parent) {
  g_autofree char *path = local_path(source->uri);
  g_autofd int current = path ? pin_path(path, 0) : -1;
  g_autofd int destination = pin_path(parent, O_DIRECTORY);
  struct stat before, now;
  return current >= 0 && unchanged(current, &source->stamp) && destination >= 0 &&
         !fstat(dir, &before) && !fstat(destination, &now) &&
         before.st_dev == now.st_dev && before.st_ino == now.st_ino;
}

static int reopen_fd(int fd, int flags) {
  char path[64];
  snprintf(path, sizeof(path), "/proc/self/fd/%d", fd);
  return open(path, flags | O_CLOEXEC);
}

static gboolean copy_to_new_file(desktop_picker *picker, const char *parent, const char *name) {
  sigset_t blocked;
  sigemptyset(&blocked);
  sigaddset(&blocked, SIGXFSZ);
  if (g_atomic_int_get(&picker->closing) || pthread_sigmask(SIG_BLOCK, &blocked, NULL))
    return FALSE;
  const copy_source *source = picker->active->source;
  g_autofd int dir = pin_path(parent, O_DIRECTORY);
  if (dir < 0)
    return FALSE;
  g_autofd int input = reopen_fd(source->fd, O_RDONLY | O_NONBLOCK);
  if (input < 0 || !unchanged(input, &source->stamp))
    return FALSE;
  g_autofd int output = openat(dir, ".", O_TMPFILE | O_WRONLY | O_CLOEXEC, 0600);
  if (output < 0)
    return FALSE;
  char bytes[65536];
  off_t remaining = source->stamp.st_size;
  while (!g_atomic_int_get(&picker->closing)) {
    ssize_t count = read(input, bytes, sizeof(bytes));
    if (count < 0 && errno == EINTR)
      continue;
    if (count < 0 || count > remaining)
      return FALSE;
    if (!count)
      break;
    for (ssize_t done = 0; done < count;) {
      ssize_t written = write(output, bytes + done, (size_t)(count - done));
      if (written < 0 && errno == EINTR)
        continue;
      if (written <= 0)
        return FALSE;
      done += written;
    }
    remaining -= count;
  }
  if (remaining || g_atomic_int_get(&picker->closing) || fsync(output))
    return FALSE;
  g_autofd int finished = reopen_fd(output, O_PATH);
  return finished >= 0 && g_clear_fd(&output, NULL) && same_paths(source, dir, parent) &&
         !g_atomic_int_get(&picker->closing) && !linkat(finished, "", dir, name, AT_EMPTY_PATH);
}

static void save_copy(desktop_picker *picker, const char *uri) {
  g_autofree char *path = local_path(uri);
  g_autofree char *canonical = path ? g_filename_to_uri(path, NULL, NULL) : NULL;
  if (!canonical || !g_utf8_validate(path, -1, NULL) || g_str_has_suffix(path, "/") ||
      g_str_has_suffix(path, "/.")) {
    complete_active(picker, DESKTOP_PICKER_INVALID_DATA, "Invalid save destination", NULL, 0);
    return;
  }
  g_autofree char *parent = g_path_get_dirname(path);
  g_autofree char *name = g_path_get_basename(path);
  desktop_picker_file result = {.uri = canonical, .name = name};
  if (!copy_to_new_file(picker, parent, name))
    result.error = "Unable to create a new file";
  complete_active(picker, DESKTOP_PICKER_OK, NULL, &result, 1);
}

static gboolean validate_and_inspect_uri(const char *raw_uri, desktop_picker_mode mode, owned_file *out) {
  char *path = local_path(raw_uri);
  if (!path)
    return FALSE;
  struct stat st;
  const gboolean directory = mode == DESKTOP_PICKER_DIRECTORY;
  if (stat(path, &st) != 0 ||
      (directory ? !S_ISDIR(st.st_mode) : !S_ISREG(st.st_mode) || st.st_size < 0)) {
    g_free(path);
    return FALSE;
  }

  char *canonical_uri = g_filename_to_uri(path, NULL, NULL);
  if (!canonical_uri || !g_str_has_prefix(canonical_uri, "file:///") ||
      !g_utf8_validate(canonical_uri, -1, NULL)) {
    g_free(canonical_uri);
    g_free(path);
    return FALSE;
  }

  if (directory) {
    g_free(path);
    out->uri = canonical_uri;
    return TRUE;
  }

  char *base = g_path_get_basename(path);
  if (base && (!base[0] || g_strcmp0(base, "/") == 0 || g_strcmp0(base, ".") == 0 ||
               !g_utf8_validate(base, -1, NULL))) {
    g_free(base);
    base = NULL;
  }

  char *mime = NULL;
  char *ct = g_content_type_guess(path, NULL, 0, NULL);
  if (ct) {
    mime = g_content_type_get_mime_type(ct);
    g_free(ct);
  }
  if (mime && (!mime[0] || !g_utf8_validate(mime, -1, NULL))) {
    g_free(mime);
    mime = NULL;
  }

  g_free(path);
  out->uri = canonical_uri;
  out->name = base;
  out->mime_type = mime;
  out->size = (int64_t)st.st_size;
  out->has_size = 1;
  return TRUE;
}

static void on_portal_response(GDBusConnection *connection, const gchar *sender_name,
                               const gchar *object_path, const gchar *interface_name,
                               const gchar *signal_name, GVariant *parameters,
                               gpointer user_data) {
  (void)connection;
  (void)sender_name;
  (void)interface_name;
  (void)signal_name;
  desktop_picker *picker = user_data;
  if (g_atomic_int_get(&picker->closing) || !picker->active)
    return;
  if (g_strcmp0(object_path, picker->active->request_path) != 0)
    return;
  if (!parameters || !g_variant_is_of_type(parameters, G_VARIANT_TYPE("(ua{sv})"))) {
    complete_active(picker, DESKTOP_PICKER_INVALID_DATA,
                    "Unexpected response from file chooser portal", NULL, 0);
    return;
  }

  guint32 response_code = 2;
  GVariant *results = NULL;
  g_variant_get(parameters, "(u@a{sv})", &response_code, &results);

  if (response_code == 1) {
    g_clear_pointer(&results, g_variant_unref);
    complete_active(picker, DESKTOP_PICKER_CANCELED, "User canceled document picker", NULL, 0);
    return;
  }
  if (response_code != 0) {
    g_clear_pointer(&results, g_variant_unref);
    complete_active(picker, DESKTOP_PICKER_ERROR, "File chooser portal interaction failed", NULL,
                    0);
    return;
  }

  GVariant *uris_variant =
      results ? g_variant_lookup_value(results, "uris", G_VARIANT_TYPE_STRING_ARRAY) : NULL;
  if (!uris_variant) {
    g_clear_pointer(&results, g_variant_unref);
    complete_active(picker, DESKTOP_PICKER_INVALID_DATA,
                    "File chooser portal returned no URIs", NULL, 0);
    return;
  }

  const gsize count = g_variant_n_children(uris_variant);
  const desktop_picker_mode mode = picker->active->mode;
  if (count == 0 || count > PICKER_MAX_FILES || (mode != DESKTOP_PICKER_FILES && count != 1)) {
    g_variant_unref(uris_variant);
    g_clear_pointer(&results, g_variant_unref);
    complete_active(picker, DESKTOP_PICKER_INVALID_DATA,
                    "File chooser portal returned an invalid file count", NULL, 0);
    return;
  }

  if (picker->active->source) {
    const char *uri = NULL;
    g_variant_get_child(uris_variant, 0, "&s", &uri);
    save_copy(picker, uri);
    g_variant_unref(uris_variant);
    g_variant_unref(results);
    return;
  }

  owned_file *owned = g_new0(owned_file, count);
  desktop_picker_file *files = g_new0(desktop_picker_file, count);
  gboolean valid = TRUE;
  for (gsize i = 0; i < count; ++i) {
    const char *raw_uri = NULL;
    g_variant_get_child(uris_variant, i, "&s", &raw_uri);
    if (g_atomic_int_get(&picker->closing) || !validate_and_inspect_uri(raw_uri, mode, &owned[i])) {
      valid = FALSE;
      break;
    }
    files[i].uri = owned[i].uri;
    files[i].name = owned[i].name;
    files[i].mime_type = owned[i].mime_type;
    files[i].size = owned[i].size;
    files[i].has_size = owned[i].has_size;
  }

  g_variant_unref(uris_variant);
  g_clear_pointer(&results, g_variant_unref);

  if (!valid) {
    free_owned_files(owned, count);
    g_free(files);
    complete_active(picker, DESKTOP_PICKER_INVALID_DATA,
                    "File chooser portal returned a non-local or invalid file URL", NULL, 0);
    return;
  }

  complete_active(picker, DESKTOP_PICKER_OK, NULL, files, (size_t)count);
  free_owned_files(owned, count);
  g_free(files);
}

static void accept_request_path(desktop_picker *picker, GVariant *reply) {
  if (g_atomic_int_get(&picker->closing)) {
    g_clear_pointer(&reply, g_variant_unref);
    return;
  }
  if (!reply) {
    complete_active(picker, DESKTOP_PICKER_ERROR, "Unable to open desktop file chooser portal",
                    NULL, 0);
    return;
  }

  const char *actual_path = NULL;
  g_variant_get(reply, "(&o)", &actual_path);
  if (actual_path && g_strcmp0(actual_path, picker->active->request_path) != 0) {
    if (picker->active->response_sub && picker->conn)
      g_dbus_connection_signal_unsubscribe(picker->conn, picker->active->response_sub);
    g_free(picker->active->request_path);
    picker->active->request_path = g_strdup(actual_path);
    picker->active->response_sub = g_dbus_connection_signal_subscribe(
        picker->conn, "org.freedesktop.portal.Desktop", "org.freedesktop.portal.Request",
        "Response", picker->active->request_path, NULL, G_DBUS_SIGNAL_FLAGS_NONE,
        on_portal_response, picker, NULL);
  }
  g_variant_unref(reply);
}

static char *sanitize_sender(const char *unique_name) {
  if (!unique_name)
    return NULL;
  if (*unique_name == ':')
    ++unique_name;
  char *copy = g_strdup(unique_name);
  for (char *c = copy; *c; ++c) {
    if (*c == '.')
      *c = '_';
  }
  return copy;
}

static void send_chooser(desktop_picker *picker, picker_request *req) {
  const char *unique = g_dbus_connection_get_unique_name(picker->conn);
  char *sender = sanitize_sender(unique);
  if (!sender || !sender[0]) {
    g_free(sender);
    complete_active(picker, DESKTOP_PICKER_ERROR, "Desktop session bus identity unavailable", NULL,
                    0);
    return;
  }

  char token[64];
  snprintf(token, sizeof(token), "unikit_%u_%08x%08x", ++picker->seq, g_random_int(),
           g_random_int());
  req->request_path = g_strdup_printf("/org/freedesktop/portal/desktop/request/%s/%s", sender,
                                      token);
  g_free(sender);

  req->response_sub = g_dbus_connection_signal_subscribe(
      picker->conn, "org.freedesktop.portal.Desktop", "org.freedesktop.portal.Request", "Response",
      req->request_path, NULL, G_DBUS_SIGNAL_FLAGS_NONE, on_portal_response, picker, NULL);

  GVariantBuilder opts;
  g_variant_builder_init(&opts, G_VARIANT_TYPE("a{sv}"));
  g_variant_builder_add(&opts, "{sv}", "handle_token", g_variant_new_string(token));
  g_variant_builder_add(&opts, "{sv}", "modal", g_variant_new_boolean(TRUE));
  if (req->source)
    g_variant_builder_add(&opts, "{sv}", "current_name", g_variant_new_string(req->source->name));
  else
    g_variant_builder_add(&opts, "{sv}", "multiple",
                          g_variant_new_boolean(req->mode == DESKTOP_PICKER_FILES));
  if (req->mode == DESKTOP_PICKER_DIRECTORY)
    g_variant_builder_add(&opts, "{sv}", "directory", g_variant_new_boolean(TRUE));

  if (req->mime_count > 0) {
    GVariantBuilder rules;
    g_variant_builder_init(&rules, G_VARIANT_TYPE("a(us)"));
    for (size_t i = 0; i < req->mime_count; ++i)
      g_variant_builder_add(&rules, "(us)", (guint32)1, req->mime_types[i]);

    GVariant *filter = g_variant_new("(s@a(us))", "Supported Files", g_variant_builder_end(&rules));
    g_variant_ref_sink(filter);

    GVariantBuilder filters;
    g_variant_builder_init(&filters, G_VARIANT_TYPE("a(sa(us))"));
    g_variant_builder_add_value(&filters, filter);
    g_variant_builder_add(&opts, "{sv}", "filters", g_variant_builder_end(&filters));
    g_variant_builder_add(&opts, "{sv}", "current_filter", filter);
    g_variant_unref(filter);
  }

  const char *title = req->source ? "Save a Copy"
                      : req->mode == DESKTOP_PICKER_DIRECTORY ? "Select Folder"
                      : req->mode == DESKTOP_PICKER_FILES   ? "Open Files"
                                                          : "Open File";
  GVariant *params = g_variant_new("(ss@a{sv})", req->parent, title, g_variant_builder_end(&opts));
  req->open_sent = TRUE;
  GVariant *reply = g_dbus_connection_call_sync(
      picker->conn, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop",
      "org.freedesktop.portal.FileChooser", req->source ? "SaveFile" : "OpenFile", params, G_VARIANT_TYPE("(o)"),
      G_DBUS_CALL_FLAGS_NONE, PICKER_OPEN_TIMEOUT_MS, picker->cancellable, NULL);
  accept_request_path(picker, reply);
}

static void on_owner_changed(GDBusConnection *conn, const char *sender, const char *path,
                             const char *interface, const char *signal, GVariant *params, gpointer data) {
  (void)sender;
  (void)path;
  (void)interface;
  (void)signal;
  desktop_picker *picker = data;
  const char *old_owner;
  g_variant_get_child(params, 1, "&s", &old_owner);
  if (conn == picker->conn && *old_owner && picker->active)
    complete_active(picker, DESKTOP_PICKER_ERROR, "File chooser portal disconnected", NULL, 0);
}

static void disconnect_bus(desktop_picker *picker) {
  if (!picker->conn)
    return;
  if (picker->owner_sub)
    g_dbus_connection_signal_unsubscribe(picker->conn, picker->owner_sub);
  picker->owner_sub = 0;
  if (picker->closed_handler)
    g_signal_handler_disconnect(picker->conn, picker->closed_handler);
  picker->closed_handler = 0;
  if (!g_dbus_connection_is_closed(picker->conn))
    g_dbus_connection_close_sync(picker->conn, NULL, NULL);
  g_clear_object(&picker->conn);
}

static void on_bus_closed(GDBusConnection *conn, gboolean remote_peer_vanished, GError *error,
                          gpointer user_data) {
  (void)remote_peer_vanished;
  (void)error;
  desktop_picker *picker = user_data;
  if (picker->conn != conn)
    return;
  complete_active(picker, DESKTOP_PICKER_ERROR, "Desktop session bus disconnected", NULL, 0);
  disconnect_bus(picker);
}

static gboolean start_on_loop(gpointer data) {
  start_dispatch *dispatch = data;
  desktop_picker *picker = dispatch->picker;
  picker_request *req = dispatch->request;
  dispatch->request = NULL;

  if (g_atomic_int_get(&picker->closing)) {
    free_request(picker, req);
    return G_SOURCE_REMOVE;
  }
  if (picker->active) {
    if (req->callback) {
      desktop_picker_result res = {
          .status = DESKTOP_PICKER_ERROR,
          .message = "File picker request already active",
          .files = NULL,
          .file_count = 0,
      };
      req->callback(req->user, &res);
    }
    free_request(picker, req);
    return G_SOURCE_REMOVE;
  }

  picker->active = req;
  if (req->source && !prepare_copy(req->source)) {
    complete_active(picker, DESKTOP_PICKER_INVALID_DATA, "Invalid file for export", NULL, 0);
    return G_SOURCE_REMOVE;
  }
  if (!req->parent[0]) {
    const size_t prefix = sizeof("wayland:") - 1;
    memcpy(req->parent, "wayland:", prefix);
    req->ticket = picker->export_parent(req->parent + prefix, sizeof(req->parent) - prefix);
    if (!req->ticket || !req->parent[prefix] || req->parent[sizeof(req->parent) - 1] ||
        g_atomic_int_get(&picker->closing)) {
      complete_active(picker, DESKTOP_PICKER_UNAVAILABLE, "No file picker parent available", NULL, 0);
      return G_SOURCE_REMOVE;
    }
  }
  if (picker->conn && !g_dbus_connection_is_closed(picker->conn)) {
    send_chooser(picker, req);
    return G_SOURCE_REMOVE;
  }

  disconnect_bus(picker);
  GError *err = NULL;
  char *address = g_dbus_address_get_for_bus_sync(G_BUS_TYPE_SESSION, picker->cancellable, &err);
  if (err || !address || !address[0]) {
    g_clear_error(&err);
    g_free(address);
    complete_active(picker, DESKTOP_PICKER_ERROR, "Desktop session bus unavailable", NULL, 0);
    return G_SOURCE_REMOVE;
  }

  picker->conn = g_dbus_connection_new_for_address_sync(
      address, G_DBUS_CONNECTION_FLAGS_AUTHENTICATION_CLIENT | G_DBUS_CONNECTION_FLAGS_MESSAGE_BUS_CONNECTION,
      NULL, picker->cancellable, NULL);
  g_free(address);
  if (!picker->conn) {
    complete_active(picker, DESKTOP_PICKER_ERROR, "Unable to connect to desktop session bus", NULL, 0);
    return G_SOURCE_REMOVE;
  }
  g_dbus_connection_set_exit_on_close(picker->conn, FALSE);
  picker->closed_handler = g_signal_connect(picker->conn, "closed", G_CALLBACK(on_bus_closed), picker);
  picker->owner_sub = g_dbus_connection_signal_subscribe(
      picker->conn, "org.freedesktop.DBus", "org.freedesktop.DBus", "NameOwnerChanged",
      "/org/freedesktop/DBus", "org.freedesktop.portal.Desktop", G_DBUS_SIGNAL_FLAGS_NONE,
      on_owner_changed, picker, NULL);
  send_chooser(picker, req);
  return G_SOURCE_REMOVE;
}

static void free_start_dispatch(gpointer data) {
  start_dispatch *dispatch = data;
  if (dispatch->request)
    free_request(NULL, dispatch->request);
  g_free(dispatch);
}

static gboolean shutdown_on_loop(gpointer user_data) {
  desktop_picker *picker = user_data;
  if (picker->active) {
    picker_request *req = picker->active;
    picker->active = NULL;
    char *req_path = g_steal_pointer(&req->request_path);
    const gboolean open_sent = req->open_sent;
    free_request(picker, req);

    if (open_sent && req_path && picker->conn && !g_dbus_connection_is_closed(picker->conn)) {
      GVariant *reply = g_dbus_connection_call_sync(
          picker->conn, "org.freedesktop.portal.Desktop", req_path, "org.freedesktop.portal.Request",
          "Close", NULL, NULL, G_DBUS_CALL_FLAGS_NO_AUTO_START, PICKER_CLOSE_TIMEOUT_MS, NULL, NULL);
      g_clear_pointer(&reply, g_variant_unref);
    }
    g_free(req_path);
  }
  g_main_loop_quit(picker->loop);
  return G_SOURCE_REMOVE;
}

static gpointer picker_thread_main(gpointer user_data) {
  desktop_picker *picker = user_data;
  g_main_context_push_thread_default(picker->context);
  g_main_loop_run(picker->loop);

  disconnect_bus(picker);
  g_main_context_pop_thread_default(picker->context);
  return NULL;
}

desktop_picker *desktop_picker_create(desktop_picker_export_fn export_parent,
                                      desktop_picker_release_fn release_parent) {
  if (!export_parent || !release_parent)
    return NULL;
  desktop_picker *picker = g_new0(desktop_picker, 1);
  picker->export_parent = export_parent;
  picker->release_parent = release_parent;
  picker->context = g_main_context_new();
  picker->loop = g_main_loop_new(picker->context, FALSE);
  picker->cancellable = g_cancellable_new();
  picker->thread = g_thread_try_new("desktop-picker", picker_thread_main, picker, NULL);
  if (!picker->thread) {
    g_object_unref(picker->cancellable);
    g_main_loop_unref(picker->loop);
    g_main_context_unref(picker->context);
    g_free(picker);
    return NULL;
  }
  return picker;
}

static int enqueue(desktop_picker *picker, uint32_t parent_xid, desktop_picker_mode mode,
                   const char *const *mime_types, size_t mime_count, const char *source_uri,
                   desktop_picker_callback callback, void *user) {
  if (!picker || !callback || mime_count > 64 || g_atomic_int_get(&picker->closing))
    return -1;
  if (mode != DESKTOP_PICKER_FILE && mode != DESKTOP_PICKER_FILES && mode != DESKTOP_PICKER_DIRECTORY)
    return -1;
  if (mime_count > 0 && (!mime_types || mode == DESKTOP_PICKER_DIRECTORY))
    return -1;

  picker_request *req = g_new0(picker_request, 1);
  if (parent_xid)
    snprintf(req->parent, sizeof(req->parent), "x11:%x", parent_xid);
  req->mode = mode;
  req->callback = callback;
  req->user = user;
  if (source_uri) {
    req->source = g_new0(copy_source, 1);
    req->source->fd = -1;
    req->source->uri = g_strdup(source_uri);
  }
  if (mime_count > 0) {
    req->mime_types = g_new0(char *, mime_count);
    req->mime_count = mime_count;
    for (size_t i = 0; i < mime_count; ++i) {
      if (!mime_types[i] || !mime_types[i][0]) {
        free_request(NULL, req);
        return -1;
      }
      req->mime_types[i] = g_strdup(mime_types[i]);
    }
  }

  start_dispatch *dispatch = g_new0(start_dispatch, 1);
  dispatch->picker = picker;
  dispatch->request = req;

  GSource *idle = g_idle_source_new();
  g_source_set_callback(idle, start_on_loop, dispatch, free_start_dispatch);
  g_source_attach(idle, picker->context);
  g_source_unref(idle);
  return 0;
}

int desktop_picker_open(desktop_picker *picker, uint32_t parent_xid, desktop_picker_mode mode,
                        const char *const *mime_types, size_t mime_count,
                        desktop_picker_callback callback, void *user) {
  return enqueue(picker, parent_xid, mode, mime_types, mime_count, NULL, callback, user);
}

int desktop_picker_save_copy(desktop_picker *picker, uint32_t parent_xid, const char *source_uri,
                             desktop_picker_callback callback, void *user) {
  if (!source_uri || !*source_uri || strnlen(source_uri, 16385) > 16384)
    return -1;
  return enqueue(picker, parent_xid, DESKTOP_PICKER_FILE, NULL, 0, source_uri, callback, user);
}

void desktop_picker_close(desktop_picker *picker) {
  if (!picker)
    return;
  if (g_atomic_int_compare_and_exchange(&picker->closing, 0, 1)) {
    g_cancellable_cancel(picker->cancellable);
    GSource *quit = g_idle_source_new();
    g_source_set_priority(quit, G_PRIORITY_HIGH);
    g_source_set_callback(quit, shutdown_on_loop, picker, NULL);
    g_source_attach(quit, picker->context);
    g_source_unref(quit);
  }
  if (picker->thread) {
    g_thread_join(picker->thread);
    picker->thread = NULL;
  }
  g_clear_object(&picker->cancellable);
  g_clear_pointer(&picker->loop, g_main_loop_unref);
  g_clear_pointer(&picker->context, g_main_context_unref);
  g_free(picker);
}
