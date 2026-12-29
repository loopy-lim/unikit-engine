#pragma once
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct fb_http_client fb_http_client;
typedef struct fb_http_packet fb_http_packet;
typedef struct {
  const uint8_t *data;
  size_t length;
} fb_http_bytes;
typedef struct {
  fb_http_bytes name, value;
} fb_http_header;
typedef struct {
  fb_http_bytes method, url, body;
  const fb_http_header *headers;
  size_t count;
  uint32_t id, timeout_ms, incremental, binary, body_base64;
} fb_http_request;
enum {
  FB_HTTP_HEADERS = 1,
  FB_HTTP_DATA = 2,
  FB_HTTP_INCREMENTAL = 3,
  FB_HTTP_PROGRESS = 4,
  FB_HTTP_DONE = 5,
  FB_HTTP_ERROR = 6,
  FB_HTTP_TIMEOUT = 7,
  FB_WS_OPEN = 8,
  FB_WS_TEXT = 9,
  FB_WS_BINARY = 10,
  FB_WS_CLOSE = 11,
  FB_WS_PING = 12
};
typedef struct {
  fb_http_bytes url;
  const fb_http_bytes *protocols;
  size_t protocol_count;
  const fb_http_header *headers;
  size_t count;
} fb_ws_request;
typedef struct {
  uint32_t kind, status, loaded;
  int32_t total;
  const fb_http_header *headers;
  size_t count;
  const uint16_t *text;
  size_t units;
} fb_http_event;

fb_http_client *fb_http_open(void);
void fb_http_close(fb_http_client *);
int32_t fb_http_start(fb_http_client *, const fb_http_request *);
#ifdef UNIKIT_HERMES_NETWORK
int32_t fb_http_start_with_credentials(fb_http_client *, const fb_http_request *, uint32_t);
int32_t fb_http_clear_cookies(fb_http_client *);
#endif
void fb_http_abort(fb_http_client *, uint32_t id);
int32_t fb_http_ready(void);
int32_t fb_ws_start(fb_http_client *, uint32_t id, const fb_ws_request *);
int32_t fb_ws_write(fb_http_client *, uint32_t id, uint32_t kind, fb_http_bytes payload, uint32_t code);
fb_http_packet *fb_http_take(fb_http_client *, uint32_t id, fb_http_event *);
void fb_http_release(fb_http_packet *);

#ifdef __cplusplus
}
#endif
