#include "presentation.h"
#include "timing.h"
#include <fcntl.h>
#include <xf86drm.h>
#include <xf86drmMode.h>
#include <wayland-client.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <poll.h>

struct tracker;
struct sample {
  struct tracker *owner;
  struct wp_presentation_feedback *feedback;
  unsigned id;
};
struct tracker {
  struct wl_display *display;
  struct wl_event_queue *queue;
  struct wp_presentation *presentation;
  struct wl_surface *surface;
  int fd;
  uint32_t crtc;
  uint64_t last;
  uint64_t period;
  struct wp_commit_timing_manager_v1 *timing;
  struct wp_commit_timer_v1 *timer;
  int clock;
  unsigned count;
  int first_presented;
  struct sample frames[512];
};
static int open_clock(struct tracker *t, const char *device) {
  t->fd = open(device, O_RDONLY | O_CLOEXEC);
  if (t->fd < 0)
    return -1;
  drmModeRes *resources = drmModeGetResources(t->fd);
  if (!resources)
    return -1;
  unsigned active = 0;
  for (int i = 0; i < resources->count_crtcs; ++i) {
    struct drm_crtc_get_sequence query = {.crtc_id = resources->crtcs[i]};
    if (drmIoctl(t->fd, DRM_IOCTL_CRTC_GET_SEQUENCE, &query) == 0 && query.active) {
      t->crtc = query.crtc_id;
      t->last = query.sequence;
      ++active;
    }
  }
  drmModeFreeResources(resources);
  if (active != 1)
    return -1;
  drmModeCrtc *crtc = drmModeGetCrtc(t->fd, t->crtc);
  if (!crtc) return -1;
  if (crtc->mode_valid && crtc->mode.clock)
    t->period = 1000000ULL * crtc->mode.htotal * crtc->mode.vtotal / crtc->mode.clock;
  drmModeFreeCrtc(crtc);
  if (!t->period || !t->timing) return -1;
  t->timer = wp_commit_timing_manager_v1_get_timer(t->timing, t->surface);
  if (!t->timer) return -1;
  fprintf(stderr, "CRTC %u %lu\n", t->crtc, t->period);
  return 0;
}
int32_t fb_present_begin(struct tracker *t, uint32_t id) {
  if (t->fd < 0)
    return 0;
  uint64_t queued;
  if (drmCrtcQueueSequence(t->fd, t->crtc, id ? 0 : DRM_CRTC_SEQUENCE_RELATIVE, id ? t->last + 1 : 1, &queued, id))
    return -1;
  struct pollfd fd = {.fd = t->fd, .events = POLLIN};
  struct drm_event_crtc_sequence event;
  if (poll(&fd, 1, 500) != 1 || !(fd.revents & POLLIN) ||
      read(t->fd, &event, sizeof(event)) != sizeof(event) || event.base.type != DRM_EVENT_CRTC_SEQUENCE ||
      event.user_data != id || event.sequence <= t->last)
    return -1;
  t->last = event.sequence;
  if (!id) {
    uint64_t target = event.time_ns + t->period - t->period / 20;
    uint64_t sec = target / 1000000000;
    wp_commit_timer_v1_set_timestamp(t->timer, sec >> 32, sec, target % 1000000000);
    fprintf(stderr, "FIRST_TARGET %lu\n",target);
  }
  fprintf(stderr, "VBLANK %u %" PRIu64 " %" PRId64 "\n", id, t->last, (int64_t)event.time_ns);
  return 0;
}
static void global(void *data, struct wl_registry *registry, uint32_t name, const char *interface,
                   uint32_t version) {
  struct tracker *t = data;
  if (!strcmp(interface, wp_commit_timing_manager_v1_interface.name) && version && !t->timing)
    t->timing = wl_registry_bind(registry, name, &wp_commit_timing_manager_v1_interface, 1);
  if (!strcmp(interface, wp_presentation_interface.name) && version >= 1 && !t->presentation)
    t->presentation = wl_registry_bind(registry, name, &wp_presentation_interface, 1);
}
static void removed(void *data, struct wl_registry *registry, uint32_t name) {
  (void)data;
  (void)registry;
  (void)name;
}
static void clock_id(void *data, struct wp_presentation *p, uint32_t clock) {
  ((struct tracker *)data)->clock = clock;
}
static void sync_output(void *data, struct wp_presentation_feedback *f, struct wl_output *out) {
  (void)data;
  (void)f;
  (void)out;
}
static void presented(void *data, struct wp_presentation_feedback *f, uint32_t hi, uint32_t lo, uint32_t ns,
                      uint32_t refresh, uint32_t seq_hi, uint32_t seq_lo, uint32_t flags) {
  struct sample *s = data;
  uint64_t timestamp = (((uint64_t)hi << 32) | lo) * 1000000000 + ns;
  uint64_t seq = ((uint64_t)seq_hi << 32) | seq_lo;
  fprintf(stderr, "DISPLAY %u %lu %u %lu %u\n", s->id, timestamp, refresh, seq, flags);
  if (!s->id) {
    s->owner->first_presented = 1;
    long pages = 0, resident = 0;
    FILE *file = fopen("/proc/self/statm", "r");
    if (file) {
      if (fscanf(file, "%ld %ld", &pages, &resident) == 2)
        fprintf(stderr, "RSS %ld\n", resident * sysconf(_SC_PAGESIZE));
      fclose(file);
    }
  }
  wp_presentation_feedback_destroy(f);
  s->feedback = NULL;
  s->owner->count--;
}
static void discarded(void *data, struct wp_presentation_feedback *f) {
  struct sample *s = data;
  fprintf(stderr, "DISCARD %u\n", s->id);
  wp_presentation_feedback_destroy(f);
  s->feedback = NULL;
  s->owner->count--;
}
static const struct wl_registry_listener registry_listener = {global, removed};
static const struct wp_presentation_listener presentation_listener = {clock_id};
static const struct wp_presentation_feedback_listener feedback_listener = {sync_output, presented, discarded};
void fb_present_destroy(struct tracker *t) {
  if (!t)
    return;
  for (unsigned i = 0; i < 512; i++)
    if (t->frames[i].feedback)
      wp_presentation_feedback_destroy(t->frames[i].feedback);
  if (t->timer) wp_commit_timer_v1_destroy(t->timer);
  if (t->timing) wp_commit_timing_manager_v1_destroy(t->timing);
  if (t->fd >= 0)
    close(t->fd);
  if (t->presentation)
    wp_presentation_destroy(t->presentation);
  if (t->queue)
    wl_event_queue_destroy(t->queue);
  free(t);
}
struct tracker *fb_present_create(struct wl_display *display, struct wl_surface *surface) {
  struct tracker *t = calloc(1, sizeof(*t));
  if (!t)
    return NULL;
  t->display = display;
  t->surface = surface;
  t->clock = -1;
  t->fd = -1;
  t->queue = wl_display_create_queue(display);
  if (!t->queue)
    goto fail;
  struct wl_display *wrapper = wl_proxy_create_wrapper(display);
  if (!wrapper)
    goto fail;
  wl_proxy_set_queue((struct wl_proxy *)wrapper, t->queue);
  struct wl_registry *registry = wl_display_get_registry(wrapper);
  wl_proxy_wrapper_destroy(wrapper);
  if (!registry)
    goto fail;
  wl_registry_add_listener(registry, &registry_listener, t);
  int status = wl_display_roundtrip_queue(display, t->queue);
  wl_registry_destroy(registry);
  if (status < 0 || !t->presentation)
    goto fail;
  wp_presentation_add_listener(t->presentation, &presentation_listener, t);
  if (wl_display_roundtrip_queue(display, t->queue) < 0 || t->clock != CLOCK_MONOTONIC)
    goto fail;
  const char *device = getenv("FB_DRM_DEVICE");
  if (device && open_clock(t, device))
    goto fail;
  fprintf(stderr, "CLOCK %d\n", t->clock);
  return t;
fail:
  fb_present_destroy(t);
  return NULL;
}
int32_t fb_present_pending(struct tracker *t) {
  if (wl_display_dispatch_queue_pending(t->display, t->queue) < 0)
    return -1;
  return t->count;
}
int32_t fb_present_finish(struct tracker *t) {
  struct timespec start, now;
  clock_gettime(CLOCK_MONOTONIC, &start);
  while (t->count) {
    clock_gettime(CLOCK_MONOTONIC, &now);
    if (now.tv_sec - start.tv_sec >= 3 || fb_present_pending(t) < 0)
      return -1;
    if (!t->count)
      break;
    if (wl_display_prepare_read_queue(t->display, t->queue) != 0)
      continue;
    struct pollfd fd = {.fd = wl_display_get_fd(t->display), .events = POLLIN};
    if (wl_display_flush(t->display) < 0 || poll(&fd, 1, 1000) <= 0 || !(fd.revents & POLLIN)) {
      wl_display_cancel_read(t->display);
      return -1;
    }
    if (wl_display_read_events(t->display) < 0)
      return -1;
  }
  return t->first_presented ? 0 : -1;
}
int32_t fb_present_request(struct tracker *t, uint32_t id) {
  if (id >= 512 || t->frames[id].owner)
    return -1;
  struct sample *s = &t->frames[id];
  s->id = id;
  s->owner = t;
  s->feedback = wp_presentation_feedback(t->presentation, t->surface);
  if (!s->feedback)
    return -1;
  t->count++;
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  uint64_t stamp = now.tv_sec * 1000000000UL + now.tv_nsec;
  fprintf(stderr, "SUBMIT %u %lu\n", id, stamp);
  return wp_presentation_feedback_add_listener(s->feedback, &feedback_listener, s);
}
