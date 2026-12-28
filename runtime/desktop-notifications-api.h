#pragma once
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct desktop_notifications desktop_notifications;

typedef enum {
  DESKTOP_NOTICE_ACCEPTED = 1,
  DESKTOP_NOTICE_ACTIVATED,
  DESKTOP_NOTICE_CLOSED,
  DESKTOP_NOTICE_FAILED,
} desktop_notice_event;

typedef void (*desktop_notice_callback)(void *user, uint64_t ticket, desktop_notice_event event);

desktop_notifications *desktop_notifications_create(desktop_notice_callback callback, void *user);
int desktop_notifications_send(desktop_notifications *service, uint64_t ticket, const char *app,
                               const char *title, const char *body);
int desktop_notifications_remove(desktop_notifications *service, uint64_t ticket);
void desktop_notifications_close(desktop_notifications *service);

#ifdef __cplusplus
}
#endif
