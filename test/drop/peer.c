#define _POSIX_C_SOURCE 200809L
#include <X11/Xlib.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static Display *d;
static Window source, target;
static Atom atom(const char *name) { return XInternAtom(d, name, False); }
static void send_message(const char *name, long a, long b, long c, long e) {
  XEvent event = {.xclient = {.type = ClientMessage, .display = d, .window = target,
    .message_type = atom(name), .format = 32, .data.l = {source, a, b, c, e}}};
  XSendEvent(d, target, False, NoEventMask, &event);
  XFlush(d);
}
int main(int argc, char **argv) {
  if (argc != 3 || !getenv("DISPLAY") || *getenv("DISPLAY") != ':') return 1;
  alarm(12);
  d = XOpenDisplay(NULL);
  if (!d) return 2;
  target = strtoul(argv[1], NULL, 10);
  source = XCreateSimpleWindow(d, DefaultRootWindow(d), 0, 0, 1, 1, 0, 0, 0);
  Atom sel = atom("XdndSelection"), type = atom("text/uri-list");
  XSetSelectionOwner(d, sel, source, CurrentTime);
  if (XGetSelectionOwner(d, sel) != source) return 3;
  send_message("XdndEnter", 5L << 24, type, None, None);
  send_message("XdndPosition", 0, (115L << 16) | 155L, CurrentTime, atom("XdndActionCopy"));
  for (;;) {
    XEvent e;
    XNextEvent(d, &e);
    if (e.type != SelectionRequest) continue;
    XSelectionRequestEvent r = e.xselectionrequest;
    if (r.selection != sel || r.target != type || r.requestor != target) return 4;
    XChangeProperty(d, target, r.property, type, 8, PropModeReplace, (unsigned char *)argv[2], strlen(argv[2]));
    XEvent reply = {.xselection = {.type = SelectionNotify, .display = d, .requestor = r.requestor,
      .selection = sel, .target = type, .property = r.property, .time = r.time}};
    XSendEvent(d, r.requestor, False, NoEventMask, &reply);
    XSync(d, False);
    break;
  }
  puts("offered");
  fflush(stdout);
  if (getchar() == 'd') {
    send_message("XdndDrop", 0, CurrentTime, 0, 0);
    for (;;) {
      XEvent event;
      XNextEvent(d, &event);
      if (event.type == ClientMessage && event.xclient.message_type == atom("XdndFinished")) break;
    }
  } else {
    send_message("XdndLeave", 0, 0, 0, 0);
  }
  XSync(d, False);
  XCloseDisplay(d);
  return 0;
}
