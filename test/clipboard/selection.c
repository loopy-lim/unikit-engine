#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
  if (argc != 3 || argv[1][0] != ':')
    return 1;
  alarm(15);
  Display *display = XOpenDisplay(argv[1]);
  if (!display)
    return 1;
  Window owner = XCreateSimpleWindow(display, DefaultRootWindow(display), 0, 0, 1, 1, 0, 0, 0);
  Atom clipboard = XInternAtom(display, "CLIPBOARD", False);
  Atom text = XInternAtom(display, "TEXT", False);
  Atom utf8 = XInternAtom(display, "UTF8_STRING", False);
  Atom incr = XInternAtom(display, "INCR", False);
  XSetSelectionOwner(display, clipboard, owner, CurrentTime);
  if (XGetSelectionOwner(display, clipboard) != owner)
    return 1;
  puts("ready");
  fflush(stdout);
  for (;;) {
    XEvent event;
    XNextEvent(display, &event);
    if (event.type != SelectionRequest)
      continue;
    XSelectionRequestEvent request = event.xselectionrequest;
    if (!strcmp(argv[2], "stall")) {
      puts("requested");
      fflush(stdout);
      pause();
      return 0;
    }
    int accept = request.target == text;
    int chunks = !strncmp(argv[2], "incr-", 5);
    int latin = !strcmp(argv[2], "latin") || !strcmp(argv[2], "incr-latin");
    Atom encoding = latin ? XA_STRING : utf8;
    const unsigned char *data = (const unsigned char *)(latin ? "\xe9\xe9" : "\xed\x95\x9c");
    int length = !strcmp(argv[2], "invalid") ? 1 : (int)strlen((const char *)data);
    XEvent reply = {.xselection = { .type = SelectionNotify, .requestor = request.requestor,
                                    .selection = clipboard, .target = request.target,
                                    .property = accept ? request.property : None, .time = request.time }};
    if (accept) {
      if (chunks) {
        unsigned long size = length;
        XSelectInput(display, request.requestor, PropertyChangeMask);
        XChangeProperty(display, request.requestor, request.property, incr, 32, PropModeReplace,
                        (const unsigned char *)&size, 1);
      } else {
        XChangeProperty(display, request.requestor, request.property, encoding, 8, PropModeReplace, data, length);
      }
    }
    XSendEvent(display, request.requestor, False, 0, &reply);
    XFlush(display);
    if (!accept || !chunks)
      continue;
    const int offsets[] = {0, 1, length, length};
    for (int i = 0; i < 3; ++i) {
      do {
        XNextEvent(display, &event);
      } while (event.type != PropertyNotify || event.xproperty.atom != request.property ||
               event.xproperty.state != PropertyDelete);
      XChangeProperty(display, request.requestor, request.property, encoding, 8, PropModeReplace,
                      data + offsets[i], offsets[i + 1] - offsets[i]);
      XFlush(display);
    }
  }
}
