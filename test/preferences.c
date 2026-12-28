#include "desktop-preferences.h"
#include <gio/gio.h>

static gint warnings;

void fb_memory_warning(void) {
  g_atomic_int_inc(&warnings);
}

static void notify(void *user) {
  g_async_queue_push(user, GINT_TO_POINTER(1));
}

int main(void) {
  g_assert_cmpstr(g_getenv("GSETTINGS_BACKEND"), ==, "memory");
  GAsyncQueue *events = g_async_queue_new();
  GSettings *interface = g_settings_new("org.gnome.desktop.interface");
  GMemoryMonitor *memory = g_memory_monitor_dup_default();
  g_assert_nonnull(memory);
  for (int i = 0; i < 40; ++i) {
    desktop_preferences *prefs = desktop_preferences_open(notify, events);
    desktop_settings initial = desktop_preferences_read(prefs);
    g_assert_cmpint(initial.dark, ==, 0);
    g_assert_true(g_settings_set_string(interface, "color-scheme", "prefer-dark"));
    if (i % 2) {
      g_assert_nonnull(g_async_queue_timeout_pop(events, 2 * G_TIME_SPAN_SECOND));
      g_assert_cmpint(desktop_preferences_read(prefs).dark, ==, 1);
    }
    g_signal_emit_by_name(memory, "low-memory-warning", G_MEMORY_MONITOR_WARNING_LEVEL_LOW);
    g_assert_cmpint(g_atomic_int_get(&warnings), ==, i + 1);
    desktop_preferences_close(prefs);
    g_signal_emit_by_name(memory, "low-memory-warning", G_MEMORY_MONITOR_WARNING_LEVEL_LOW);
    g_assert_cmpint(g_atomic_int_get(&warnings), ==, i + 1);
    while (g_async_queue_try_pop(events)) {}
    g_assert_true(g_settings_set_string(interface, "color-scheme", "default"));
    g_assert_cmpint(g_async_queue_length(events), ==, 0);
  }
  g_object_unref(memory);
  g_object_unref(interface);
  g_async_queue_unref(events);
  return 0;
}
