#pragma once
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct desktop_picker desktop_picker;

typedef enum {
  DESKTOP_PICKER_FILE,
  DESKTOP_PICKER_FILES,
  DESKTOP_PICKER_DIRECTORY,
} desktop_picker_mode;

typedef enum {
  DESKTOP_PICKER_OK = 0,
  DESKTOP_PICKER_CANCELED = 1,
  DESKTOP_PICKER_INVALID_DATA = 2,
  DESKTOP_PICKER_ERROR = 3,
  DESKTOP_PICKER_UNAVAILABLE = 4,
} desktop_picker_status;

typedef struct {
  const char *uri;
  const char *name;
  const char *mime_type;
  const char *error;
  int64_t size;
  int has_size;
} desktop_picker_file;

typedef struct {
  desktop_picker_status status;
  const char *message;
  const desktop_picker_file *files;
  size_t file_count;
} desktop_picker_result;

typedef void (*desktop_picker_callback)(void *user, const desktop_picker_result *result);

uint32_t fb_picker_parent(void);

typedef uint64_t (*desktop_picker_export_fn)(char *handle, size_t capacity);
typedef void (*desktop_picker_release_fn)(uint64_t ticket);
uint64_t fb_picker_export(char *handle, size_t capacity);
void fb_picker_release(uint64_t ticket);

desktop_picker *desktop_picker_create(desktop_picker_export_fn export_parent,
                                      desktop_picker_release_fn release_parent);
int desktop_picker_open(desktop_picker *picker, uint32_t parent_xid, desktop_picker_mode mode,
                        const char *const *mime_types, size_t mime_count,
                        desktop_picker_callback callback, void *user);
int desktop_picker_save_copy(desktop_picker *picker, uint32_t parent_xid, const char *source_uri,
                             desktop_picker_callback callback, void *user);
void desktop_picker_close(desktop_picker *picker);

#ifdef __cplusplus
}
#endif
