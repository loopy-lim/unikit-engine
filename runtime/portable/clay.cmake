find_package(PkgConfig REQUIRED)
pkg_check_modules(PANGO REQUIRED IMPORTED_TARGET pangocairo fontconfig)
target_sources(modules PRIVATE ${input_sources} ${image_sources})
set_source_files_properties(fabric.cpp PROPERTIES COMPILE_DEFINITIONS "UNIKIT_PORTABLE;UNIKIT_CLAY")
set(bridge "${RUSTRA}/package/native/cpp/UnikitJSIBridge.cpp")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${bridge}")
file(READ "${bridge}" rustra_source)
string(REPLACE "namespace unikit_bridge::core {" "namespace core {" rustra_source "${rustra_source}")
string(REPLACE "#if defined(__APPLE__) || defined(__ANDROID__)\n  auto* nativeInvoker" "#if defined(__linux__)\n  auto* nativeInvoker" rustra_source "${rustra_source}")
file(CONFIGURE OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/LinuxRustra.cpp" CONTENT "#include <ReactCommon/CallInvoker.h>\n@rustra_source@" @ONLY)
add_executable(unikit-hermes portable/clay.cpp portable/clay-tree.cpp portable/clay-svg.cpp portable/host.cpp portable/worklets.cpp
  portable/gesture.cpp portable/animation.cpp portable/scene.cpp portable/network.cpp portable/blob.cpp portable/multipart.cpp
  portable/number-format.cpp "${RN}/jsi/jsi/jsilib-posix.cpp" "${CMAKE_CURRENT_BINARY_DIR}/LinuxRustra.cpp"
  "${RUSTRA}/unikit-generated-codecs.cpp")
target_compile_definitions(unikit-hermes PRIVATE UNIKIT_PORTABLE UNIKIT_CLAY UNIKIT_HERMES_NETWORK)
target_include_directories(unikit-hermes PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}" "${RENDERER}/imagemanager/platform/cxx"
  "${input}/platform/ios" "${RN}/../React" "${RN}/../React/FBReactNativeSpec" "${RN}/reactperflogger"
  "${HERMES}/API" "${HERMES}/public" "${HERMES_BUILD}/public" "${RUSTRA}" "${RUSTRA}/package/native/cpp")
target_link_options(unikit-hermes PRIVATE -Wl,--gc-sections)
target_link_libraries(unikit-hermes PRIVATE -Wl,--start-group fabric modules native_runtime
  "${RUSTRA}/target/release/libunikit_engine_core.a" "${HERMES_BUILD}/lib/libhermesvm_a.a"
  "${HERMES_BUILD}/jsi/libjsi.a" "${HERMES_BUILD}/external/boost/boost_1_86_0/libs/context/libboost_context.a"
  "${DEPS}/glog/lib/libglog.a" -Wl,--end-group PkgConfig::PANGO double-conversion fmt atomic sqlite3 icui18n icuuc dl pthread ${UNIKIT_PLUGIN_LIBRARIES})
