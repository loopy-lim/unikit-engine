#pragma once
#include <jsi/jsi.h>
#include "desktop-svg.h"
#if !defined(UNIKIT_PORTABLE) || defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
#include "desktop-gestures.h"
#endif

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
        facebook::react::addDesktopSvgConfigs(view);
#ifndef UNIKIT_PORTABLE
        view("RCTDragDropView", {"mode", "scope", "dropTypes"}, {"DragEnter", "DragOver", "DragLeave", "Drop"});
        view("ContextMenu", {"actions", "disabled"}, {"Press", "Cancel"}, true);
#endif
#if !defined(UNIKIT_PORTABLE) || defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
        facebook::react::addDesktopGestureConfigs(view);
#endif
        constants.setProperty(rt, "genericDirectEventTypes", js::Object(rt));
        constants.setProperty(rt, "genericBubblingEventTypes", js::Object(rt));
        return constants;
      }));
}
