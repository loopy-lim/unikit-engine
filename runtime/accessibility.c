#include "desktop-preferences.h"
#include <gio/gio.h>
#include <stdio.h>

struct desktop_preferences {
  GMainLoop *loop;
  GThread *thread;
  GSettings *appearance;
  GSettings *screen_reader;
  GSettings *animations;
  GMemoryMonitor *memory;
  gulong warning;
  void (*changed)(void *);
  void *user;
};

static void low_memory(GMemoryMonitor *monitor, GMemoryMonitorWarningLevel level, gpointer data) {
  fb_memory_warning();
}

static void settings_changed(GSettings *settings, const char *key, gpointer data) {
  desktop_preferences *prefs = data;
  prefs->changed(prefs->user);
}

static GSettings *watch(desktop_preferences *prefs, const char *schema_name, const char *key) {
  GSettingsSchemaSource *source = g_settings_schema_source_get_default();
  if (!source)
    return NULL;
  GSettingsSchema *schema = g_settings_schema_source_lookup(source, schema_name, TRUE);
  if (!schema)
    return NULL;
  GSettings *settings = NULL;
  if (g_settings_schema_has_key(schema, key)) {
    settings = g_settings_new_full(schema, NULL, NULL);
    char *signal = g_strconcat("changed::", key, NULL);
    g_signal_connect(settings, signal, G_CALLBACK(settings_changed), prefs);
    g_free(signal);
  }
  g_settings_schema_unref(schema);
  return settings;
}

static gpointer dispatch(gpointer loop) {
  g_main_loop_run(loop);
  return NULL;
}

static gboolean stop(gpointer loop) {
  g_main_loop_quit(loop);
  return G_SOURCE_REMOVE;
}

desktop_preferences *desktop_preferences_open(void (*changed)(void *), void *user) {
  desktop_preferences *prefs = g_new0(desktop_preferences, 1);
  prefs->changed = changed;
  prefs->user = user;
  GMainContext *context = g_main_context_new();
  prefs->loop = g_main_loop_new(context, FALSE);
  g_main_context_push_thread_default(context);
  prefs->appearance = watch(prefs, "org.gnome.desktop.interface", "color-scheme");
  prefs->screen_reader = watch(prefs, "org.gnome.desktop.a11y.applications", "screen-reader-enabled");
  prefs->animations = watch(prefs, "org.gnome.desktop.interface", "enable-animations");
  prefs->memory = g_memory_monitor_dup_default();
  if (prefs->memory)
    prefs->warning = g_signal_connect(prefs->memory, "low-memory-warning", G_CALLBACK(low_memory), NULL);
  g_main_context_pop_thread_default(context);
  g_main_context_unref(context);
  prefs->thread = g_thread_try_new("gsettings", dispatch, prefs->loop, NULL);
  if (!prefs->thread)
    fputs("GSettings changes unavailable: dispatcher thread failed\n", stderr);
  return prefs;
}

desktop_settings desktop_preferences_read(desktop_preferences *prefs) {
  desktop_settings result = {-1, -1, -1};
  if (!prefs)
    return result;
  if (prefs->appearance) {
    char *value = g_settings_get_string(prefs->appearance, "color-scheme");
    result.dark = g_str_equal(value, "prefer-dark");
    g_free(value);
  }
  if (prefs->screen_reader)
    result.reader = g_settings_get_boolean(prefs->screen_reader, "screen-reader-enabled");
  if (prefs->animations)
    result.reduced = !g_settings_get_boolean(prefs->animations, "enable-animations");
  return result;
}

void desktop_preferences_close(desktop_preferences *prefs) {
  if (!prefs)
    return;
  if (prefs->thread) {
    GSource *quit = g_idle_source_new();
    g_source_set_priority(quit, G_PRIORITY_HIGH);
    g_source_set_callback(quit, stop, prefs->loop, NULL);
    g_source_attach(quit, g_main_loop_get_context(prefs->loop));
    g_source_unref(quit);
    g_thread_join(prefs->thread);
  }
  if (prefs->memory) {
    g_signal_handler_disconnect(prefs->memory, prefs->warning);
    g_object_unref(prefs->memory);
  }
  g_clear_object(&prefs->appearance);
  g_clear_object(&prefs->screen_reader);
  g_clear_object(&prefs->animations);
  g_main_loop_unref(prefs->loop);
  g_free(prefs);
}
