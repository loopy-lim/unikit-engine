#pragma once
#include <react/renderer/components/image/ImageEventEmitter.h>
#include <react/renderer/components/image/ImageProps.h>
#include <react/renderer/components/iostextinput/TextInputComponentDescriptor.h>
#include <react/renderer/components/scrollview/ScrollContentViewComponentDescriptor.h>
#include <react/renderer/components/scrollview/ScrollViewComponentDescriptor.h>
#include <react/renderer/components/view/ViewComponentDescriptor.h>

namespace facebook::react {
inline constexpr char safeViewName[] = "RNCSafeAreaView";
using DesktopSafeView = ConcreteViewShadowNode<safeViewName, ViewProps, ViewEventEmitter>;
inline constexpr char screenContainerName[] = "RNSScreenContainer";
using DesktopScreenContainer = ConcreteViewShadowNode<screenContainerName, ViewProps, ViewEventEmitter>;
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
inline constexpr char stackName[] = "RNSScreenStack";
inline constexpr char contentName[] = "RNSScreenContentWrapper";
inline constexpr char headerName[] = "RNSScreenStackHeaderConfig";
using DesktopStack = ConcreteViewShadowNode<stackName, ViewProps, ViewEventEmitter>;
using DesktopContent = ConcreteViewShadowNode<contentName, ViewProps, ViewEventEmitter>;
class StackHeaderProps final : public ViewProps {
public:
  bool hidden = false;
  StackHeaderProps() = default;
  StackHeaderProps(const PropsParserContext &context, const StackHeaderProps &source, const RawProps &raw)
      : ViewProps(context, source, raw), hidden(convertRawProp(context, raw, "hidden", source.hidden, false)) {}
};
using DesktopStackHeader = ConcreteViewShadowNode<headerName, StackHeaderProps, ViewEventEmitter>;
#endif
inline constexpr char screenNavName[] = "RNSScreenNavigationContainer";
using DesktopNavigation = ConcreteViewShadowNode<screenNavName, ViewProps, ViewEventEmitter>;
inline constexpr char refreshName[] = "PullToRefreshView";
class RefreshProps final : public ViewProps {
public:
  bool refreshing = false;
  Float progressViewOffset{};
  SharedColor tintColor{};
  RefreshProps() = default;
  RefreshProps(const PropsParserContext &context, const RefreshProps &source, const RawProps &raw)
      : ViewProps(context, source, raw),
        refreshing(convertRawProp(context, raw, "refreshing", source.refreshing, false)),
        progressViewOffset(convertRawProp(context, raw, "progressViewOffset", source.progressViewOffset, Float{})),
        tintColor(convertRawProp(context, raw, "tintColor", source.tintColor, SharedColor{})) {}
};
class RefreshEmitter final : public ViewEventEmitter {
public:
  using ViewEventEmitter::ViewEventEmitter;
  void onRefresh() const { dispatchEvent("refresh", folly::dynamic::object()); }
};
using DesktopRefresh = ConcreteViewShadowNode<refreshName, RefreshProps, RefreshEmitter>;
inline constexpr char screenName[] = "RNSScreen";
class ScreenProps final : public ViewProps {
public:
  Float activityState{-1};
  ScreenProps() = default;
  ScreenProps(const PropsParserContext &context, const ScreenProps &source, const RawProps &raw)
      : ViewProps(context, source, raw),
        activityState(convertRawProp(context, raw, "activityState", source.activityState, Float{-1})) {}
};
using DesktopScreen = ConcreteViewShadowNode<screenName, ScreenProps, ViewEventEmitter>;
inline constexpr char spinnerName[] = "ActivityIndicatorView";
class SpinnerProps final : public ViewProps {
public:
  SharedColor color{};
  bool animating = true;
  SpinnerProps() = default;
  SpinnerProps(const PropsParserContext &context, const SpinnerProps &source, const RawProps &raw)
      : ViewProps(context, source, raw),
        color(convertRawProp(context, raw, "color", source.color, blackColor())),
        animating(convertRawProp(context, raw, "animating", source.animating, true)) {}
};
using DesktopSpinner = ConcreteViewShadowNode<spinnerName, SpinnerProps, ViewEventEmitter>;
inline constexpr char dragDropName[] = "DragDropView";
class DropProps final : public ViewProps {
public:
  std::string mode, scope;
  std::vector<std::string> types;
  DropProps() = default;
  DropProps(const PropsParserContext &context, const DropProps &source, const RawProps &raw)
      : ViewProps(context, source, raw),
        mode(convertRawProp(context, raw, "mode", source.mode, std::string{})),
        scope(convertRawProp(context, raw, "scope", source.scope, std::string{})),
        types(convertRawProp(context, raw, "dropTypes", source.types, std::vector<std::string>{})) {}
  bool acceptsFiles() const {
    return (mode == "drop" || mode == "drag-drop") && (scope.empty() || scope == "system") &&
           (types.empty() || std::find(types.begin(), types.end(), "public.file-url") != types.end());
  }
};
class DropEmitter final : public ViewEventEmitter {
public:
  using ViewEventEmitter::ViewEventEmitter;
};
using DesktopDrop = ConcreteViewShadowNode<dragDropName, DropProps, DropEmitter>;
inline constexpr char providerName[] = "RNCSafeAreaProvider";
inline constexpr char localImageName[] = "Image";
using DesktopProvider = ConcreteViewShadowNode<providerName, ViewProps, ViewEventEmitter>;
using DesktopImage = ConcreteViewShadowNode<localImageName, ImageProps, ImageEventEmitter>;
} // namespace facebook::react
