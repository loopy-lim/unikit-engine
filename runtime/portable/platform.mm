#import <Foundation/Foundation.h>
#include <jsi/jsi.h>

void installMacPlatform(facebook::jsi::Runtime &rt) {
  namespace jsi = facebook::jsi;
  auto version = NSProcessInfo.processInfo.operatingSystemVersion;
  auto os = std::to_string(version.majorVersion) + "." + std::to_string(version.minorVersion) + "." +
      std::to_string(version.patchVersion);
  auto style = [NSUserDefaults.standardUserDefaults stringForKey:@"AppleInterfaceStyle"];
  rt.global().setProperty(rt, "__unikitOSVersion", jsi::String::createFromAscii(rt, os.c_str()));
  rt.global().setProperty(rt, "__unikitDark", bool([style isEqualToString:@"Dark"]));
}
