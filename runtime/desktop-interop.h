#pragma once
#include <jsi/jsi.h>
#include "desktop-svg.h"
#include "desktop-gestures.h"

inline void installDesktopViewConfigs(facebook::jsi::Runtime &rt) {
  namespace js = facebook::jsi;
  const char *name = "RN$LegacyInterop_UIManager_getConstants";
  rt.global().setProperty(rt, name, js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, name), 0,
      [](js::Runtime &rt, const auto &, const auto *, size_t) {
        js::Object constants(rt);
        auto view = [&](const char *name, std::initializer_list<const char *> props,
                        std::initializer_list<const char *> events, bool bubbles = false) {
          js::Object config(rt), attributes(rt), direct(rt);
          for (auto key : props)
            attributes.setProperty(rt, key, "id");
          for (auto key : events) {
            js::Object event(rt);
            auto registration = std::string("on") + key;
            attributes.setProperty(rt, registration.c_str(), bubbles ? "RCTBubblingEventBlock" : "RCTDirectEventBlock");
            if (bubbles) {
              js::Object phases(rt);
              phases.setProperty(rt, "bubbled", js::String::createFromUtf8(rt, registration));
              phases.setProperty(rt, "captured", js::String::createFromUtf8(rt, registration + "Capture"));
              event.setProperty(rt, "phasedRegistrationNames", std::move(phases));
            } else {
              event.setProperty(rt, "registrationName", js::String::createFromUtf8(rt, registration));
            }
            direct.setProperty(rt, (std::string("top") + key).c_str(), std::move(event));
          }
          config.setProperty(rt, "NativeProps", std::move(attributes));
          config.setProperty(rt, bubbles ? "bubblingEventTypes" : "directEventTypes", std::move(direct));
          constants.setProperty(rt, name, std::move(config));
        };
        view("RCTDragDropView", {"mode", "scope", "dropTypes"}, {"DragEnter", "DragOver", "DragLeave", "Drop"});
        view("ContextMenu", {"actions", "disabled"}, {"Press", "Cancel"}, true);
        facebook::react::addDesktopSvgConfigs(view);
        facebook::react::addDesktopGestureConfigs(view);
        constants.setProperty(rt, "genericDirectEventTypes", js::Object(rt));
        constants.setProperty(rt, "genericBubblingEventTypes", js::Object(rt));
        return constants;
      }));
}
