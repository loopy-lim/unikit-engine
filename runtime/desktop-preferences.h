#pragma once
#ifdef __cplusplus
extern "C" {
#endif

typedef struct desktop_preferences desktop_preferences;
typedef struct {
  int dark;
  int reader;
  int reduced;
} desktop_settings;

desktop_preferences *desktop_preferences_open(void (*changed)(void *), void *user);
desktop_settings desktop_preferences_read(desktop_preferences *prefs);
void desktop_preferences_close(desktop_preferences *prefs);
void fb_memory_warning(void);

#ifdef __cplusplus
}
#endif
