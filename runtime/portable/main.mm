#include "mac.h"

int main(int argc, char **argv) {
  @autoreleasepool {
    NSBundle *bundle = NSBundle.mainBundle;
    NSString *app = [bundle objectForInfoDictionaryKey:@"UniKitApp"];
    if (!app) return runMacApp(argc, argv, DesktopView.class);
    NSString *init = [bundle pathForResource:@"init" ofType:@"js"];
    NSString *entry = [bundle pathForResource:@"app.bundle" ofType:@"js"];
    if (!init || !entry || !app.length) {
      fprintf(stderr, "Invalid UniKit application bundle\n");
      return 1;
    }
    const char *args[] = {argv[0], init.fileSystemRepresentation, entry.fileSystemRepresentation, app.UTF8String};
    return runMacApp(4, args, DesktopView.class);
  }
}
