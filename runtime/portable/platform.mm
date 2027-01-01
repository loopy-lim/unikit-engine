#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#include <jsi/jsi.h>
#include <cctype>
#include <string>

namespace {
NSURL *validatedExternalURL(const std::string &raw) {
  if (raw.empty() || raw.size() > 4096) return nil;
  for (unsigned char ch : raw) {
    if (ch < 0x20 || ch == 0x7f || std::isspace(ch)) return nil;
  }
  NSString *str = [[NSString alloc] initWithBytes:raw.data() length:raw.size() encoding:NSUTF8StringEncoding];
  if (!str) return nil;
  NSURLComponents *components = [NSURLComponents componentsWithString:str];
  if (!components || !components.scheme.length || components.user.length || components.password.length) return nil;
  NSString *scheme = components.scheme.lowercaseString;
  if ([scheme isEqualToString:@"file"] || [scheme isEqualToString:@"javascript"] ||
      [scheme isEqualToString:@"data"] || [scheme isEqualToString:@"blob"]) {
    return nil;
  }
  return components.URL;
}
}

void installMacPlatform(facebook::jsi::Runtime &rt) {
  namespace jsi = facebook::jsi;
  auto version = NSProcessInfo.processInfo.operatingSystemVersion;
  auto os = std::to_string(version.majorVersion) + "." + std::to_string(version.minorVersion) + "." +
      std::to_string(version.patchVersion);
  auto style = [NSUserDefaults.standardUserDefaults stringForKey:@"AppleInterfaceStyle"];
  rt.global().setProperty(rt, "__unikitOSVersion", jsi::String::createFromAscii(rt, os.c_str()));
  rt.global().setProperty(rt, "__unikitDark", bool([style isEqualToString:@"Dark"]));
  rt.global().setProperty(rt, "__unikitCanOpenURL", jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "__unikitCanOpenURL"), 1,
      [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
        if (count < 1 || !args[0].isString()) return jsi::Value(false);
        NSURL *url = validatedExternalURL(args[0].asString(rt).utf8(rt));
        if (!url) return jsi::Value(false);
        NSURL *app = [NSWorkspace.sharedWorkspace URLForApplicationToOpenURL:url];
        return jsi::Value(app != nil);
      }));
  rt.global().setProperty(rt, "__unikitOpenURL", jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "__unikitOpenURL"), 1,
      [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
        if (count < 1 || !args[0].isString()) return jsi::Value(false);
        NSURL *url = validatedExternalURL(args[0].asString(rt).utf8(rt));
        if (!url) return jsi::Value(false);
        return jsi::Value(bool([NSWorkspace.sharedWorkspace openURL:url]));
      }));
  rt.global().setProperty(rt, "__unikitOpenSettings", jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "__unikitOpenSettings"), 0,
      [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
        NSURL *url = [NSURL URLWithString:@"x-apple.systempreferences:"];
        return jsi::Value(url && bool([NSWorkspace.sharedWorkspace openURL:url]));
      }));
  NSDictionary *viewport = [NSBundle.mainBundle objectForInfoDictionaryKey:@"UniKitViewport"];
  if ([viewport isKindOfClass:NSDictionary.class]) {
    if (!std::getenv("UNIKIT_IOS_PROFILE")) {
      NSString *persona = viewport[@"persona"];
      if ([persona isKindOfClass:NSString.class] && [persona isEqualToString:@"ios"]) {
        rt.global().setProperty(rt, "__unikitProfile", jsi::String::createFromAscii(rt, "ios"));
      }
    }
    if (!std::getenv("UNIKIT_INTERFACE_IDIOM")) {
      NSString *idiom = viewport[@"idiom"];
      if ([idiom isKindOfClass:NSString.class] &&
          ([idiom isEqualToString:@"phone"] || [idiom isEqualToString:@"pad"] ||
           [idiom isEqualToString:@"desktop"] || [idiom isEqualToString:@"mac"])) {
        rt.global().setProperty(rt, "__unikitInterfaceIdiom", jsi::String::createFromAscii(rt, idiom.UTF8String));
      }
    }
    if (!std::getenv("UNIKIT_SAFE_AREA_INSETS")) {
      NSDictionary *insets = viewport[@"safeArea"];
      if ([insets isKindOfClass:NSDictionary.class]) {
        int top = [insets[@"top"] intValue], right = [insets[@"right"] intValue];
        int bottom = [insets[@"bottom"] intValue], left = [insets[@"left"] intValue];
        if (top >= 0 && top <= 256 && right >= 0 && right <= 256 && bottom >= 0 && bottom <= 256 && left >= 0 && left <= 256) {
          jsi::Object obj(rt);
          obj.setProperty(rt, "top", top);
          obj.setProperty(rt, "right", right);
          obj.setProperty(rt, "bottom", bottom);
          obj.setProperty(rt, "left", left);
          rt.global().setProperty(rt, "__unikitSafeAreaInsets", std::move(obj));
        }
      }
    }
  }
}
