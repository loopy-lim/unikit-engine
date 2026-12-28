#include "desktop-picker.c"
#include "wayland-parent.c"
#include <assert.h>

static uint64_t acquired;
static uint64_t released;
static size_t results;
static desktop_picker_status expected;

static uint64_t acquire(char *dest, size_t capacity) {
  assert(capacity == 256);
  ++acquired;
  if (acquired == 1)
    return 0;
  if (acquired == 2)
    memset(dest, 'x', capacity);
  if (acquired == 4)
    memcpy(dest, "test-parent", sizeof("test-parent"));
  return acquired;
}

static void release(uint64_t ticket) {
  assert(ticket == acquired && ticket > released);
  released = ticket;
}

static void result(void *data, const desktop_picker_result *r) {
  desktop_picker *picker = data;
  assert(!picker->active && r && r->status == expected && !r->file_count && !r->files);
  ++results;
}

static void complete(desktop_picker *picker, uint32_t xid, desktop_picker_status status) {
  expected = status;
  size_t before = results;
  assert(!desktop_picker_open(picker, xid, DESKTOP_PICKER_FILE, NULL, 0, result, picker));
  assert(g_main_context_iteration(picker->context, FALSE));
  assert(results == before + 1 && !picker->active);
}

static void check_handle(const char *text, int valid) {
  struct window_export w = {0};
  handle(&w, NULL, text);
  assert(w.ready && (valid ? strcmp(w.handle, text) == 0 : !*w.handle));
  handle(&w, NULL, "replacement");
  assert(valid ? strcmp(w.handle, text) == 0 : !*w.handle);
}

int main(void) {
  assert(!g_getenv("DBUS_SESSION_BUS_ADDRESS") && !g_getenv("DISPLAY") && !g_getenv("WAYLAND_DISPLAY"));
  check_handle("", 0);
  check_handle("a\n", 0);
  check_handle("a b", 0);
  check_handle("a\x7f", 0);
  check_handle("\xf0\x9f\x8c\x90", 0);
  check_handle("a-B_9", 1);
  char large[257];
  memset(large, 'a', sizeof(large));
  large[256] = 0;
  check_handle(large, 0);
  check_handle(large + 1, 1);
  assert(!desktop_picker_create(NULL, release));
  assert(!desktop_picker_create(acquire, NULL));
  desktop_picker p = {.context = g_main_context_new(), .export_parent = acquire, .release_parent = release};
  g_main_context_push_thread_default(p.context);
  g_setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/tmp/no-service", TRUE);
  complete(&p, 99, DESKTOP_PICKER_ERROR);
  assert(!acquired && !released);
  complete(&p, 0, DESKTOP_PICKER_UNAVAILABLE);
  assert(acquired == 1 && !released);
  complete(&p, 0, DESKTOP_PICKER_UNAVAILABLE);
  assert(acquired == 2 && released == 2);
  complete(&p, 0, DESKTOP_PICKER_UNAVAILABLE);
  assert(acquired == 3 && released == 3);
  complete(&p, 0, DESKTOP_PICKER_ERROR);
  assert(acquired == 4 && released == 4);
  assert(!desktop_picker_open(&p, 0, DESKTOP_PICKER_FILE, NULL, 0, result, &p));
  g_atomic_int_set(&p.closing, 1);
  assert(g_main_context_iteration(p.context, FALSE));
  assert(results == 5 && acquired == 4 && released == 4);
  g_main_context_pop_thread_default(p.context);
  g_main_context_unref(p.context);
  puts("PICKER_PARENT_CONTROLS_OK");
}
