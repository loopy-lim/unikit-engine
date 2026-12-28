file(GLOB portable_modules CONFIGURE_DEPENDS
  "${RN}/react/performance/timeline/*.cpp" "${RN}/react/performance/cdpmetrics/*.cpp"
  "${RN}/react/nativemodule/core/ReactCommon/*.cpp" "${RN}/react/nativemodule/dom/*.cpp"
  "${RN}/react/nativemodule/microtasks/*.cpp" "${RN}/react/nativemodule/featureflags/*.cpp"
  "${RENDERER}/leakchecker/*.cpp" "${RENDERER}/uimanager/consistency/*.cpp"
  "${RENDERER}/animationbackend/*.cpp" "${RENDERER}/viewtransition/*.cpp"
  "${RENDERER}/components/legacyviewmanagerinterop/*.cpp" "${RN}/jsinspector-modern/ConsoleTask*.cpp")
file(GLOB animated_sources CONFIGURE_DEPENDS "${RENDERER}/animated/*.cpp" "${RENDERER}/animated/drivers/*.cpp"
  "${RENDERER}/animated/nodes/*.cpp" "${RENDERER}/animated/event_drivers/*.cpp" "${RENDERER}/animated/internal/*.cpp")
list(REMOVE_ITEM animated_sources "${RENDERER}/animated/NativeAnimatedNodesManagerProvider.cpp")
include_directories("${RN}/../React" "${RN}/../React/FBReactNativeSpec" "${RN}/reactperflogger")
target_sources(fabric PRIVATE ${animated_sources} ${portable_modules} ${input_sources} ${image_sources}
  "${RN}/jsi/jsi/JSIDynamic.cpp" "${RN}/jsinspector-modern/InspectorFlags.cpp"
  "${RN}/jsinspector-modern/tracing/EventLoopReporter.cpp" "${RN}/cxxreact/ReactMarker.cpp"
  "${RN}/react/bridging/LongLivedObject.cpp" "${RN}/jserrorhandler/ErrorUtils.cpp")
set_source_files_properties(fabric.cpp PROPERTIES COMPILE_DEFINITIONS UNIKIT_PORTABLE)
set(skia_libs)
foreach(lib skparagraph skshaper skunicode_icu skunicode_core skia)
  find_library(${lib}_path ${lib} PATHS "${SKIA}/skia-binaries" NO_DEFAULT_PATH REQUIRED)
  list(APPEND skia_libs ${${lib}_path})
endforeach()
add_library(app_host STATIC portable/animation.cpp portable/compositor.cpp portable/gesture.cpp portable/host.cpp portable/layers.cpp portable/scene.cpp portable/svg.cpp portable/frame-bridge.cpp ${platform_sources})
set_source_files_properties(portable/image.mm PROPERTIES COMPILE_OPTIONS -fobjc-arc)
target_include_directories(app_host PRIVATE "${RENDERER}/imagemanager/platform/cxx" "${input}/platform/ios")
target_include_directories(app_host PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}" "${SKIA}/skia-m159.1")
target_compile_definitions(app_host PRIVATE UNIKIT_PORTABLE)
target_link_libraries(app_host PUBLIC fabric sqlite3 ${skia_libs} ${platform_libs} "-framework ImageIO")
target_link_options(app_host INTERFACE -Wl,-dead_strip)
add_library(jsc_host STATIC portable/jsc.cpp "${RN}/jsc/JSCRuntime.cpp")
target_link_libraries(jsc_host PUBLIC app_host "-framework JavaScriptCore")
add_library(mac_window OBJECT portable/mac.mm portable/editor.mm)
target_compile_options(mac_window PRIVATE -fobjc-arc)
target_link_libraries(mac_window PUBLIC app_host)
execute_process(COMMAND node -p "require('node:path').resolve(process.execPath, '../../include/node')"
  OUTPUT_VARIABLE node_headers OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
find_path(node_api_include node_api.h HINTS "${node_headers}" REQUIRED)
add_library(bun_bridge STATIC portable/bun-jsi.cpp)
target_include_directories(bun_bridge PUBLIC "${node_api_include}")
target_link_libraries(bun_bridge PUBLIC app_host)
add_library(unikit_bun MODULE portable/bun.mm)
add_library(bun-app-test MODULE EXCLUDE_FROM_ALL portable/bun.mm ../test/macos/apps.mm ../test/macos/animation.mm ../test/macos/motion.mm ../test/macos/remote.mm)
target_compile_definitions(bun-app-test PRIVATE UNIKIT_APP_CHECK)
foreach(target unikit_bun bun-app-test)
  set_target_properties(${target} PROPERTIES PREFIX "" SUFFIX ".node")
  target_compile_options(${target} PRIVATE -fobjc-arc)
  target_link_libraries(${target} PRIVATE mac_window bun_bridge)
  target_link_options(${target} PRIVATE -undefined dynamic_lookup)
endforeach()
add_executable(rn-host portable/main.mm)
target_link_libraries(rn-host PRIVATE mac_window jsc_host)
add_executable(mac-app-test EXCLUDE_FROM_ALL ../test/macos/apps.mm)
target_compile_options(mac-app-test PRIVATE -fobjc-arc)
target_link_libraries(mac-app-test PRIVATE mac_window jsc_host)
add_executable(mac-remote-test EXCLUDE_FROM_ALL ../test/macos/remote.mm)
target_compile_options(mac-remote-test PRIVATE -fobjc-arc)
target_link_libraries(mac-remote-test PRIVATE mac_window jsc_host)
add_executable(fabric-test EXCLUDE_FROM_ALL ../test/macos/fabric.cpp)
target_link_libraries(fabric-test PRIVATE jsc_host)
