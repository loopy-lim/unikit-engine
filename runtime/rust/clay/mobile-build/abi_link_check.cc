// Verifies C ABI header & dynamic-link compatibility between runtime/rust/clay/src/sdk.rs
// and a mobile Clay windowless shared library.
#include <cstddef>
#include <cstdint>

#include "capi/lynx_log_capi.h"
#include "capi/lynx_native_module_capi.h"
#include "capi/lynx_template_data_capi.h"
#include "capi/lynx_update_meta_capi.h"
#include "capi/lynx_view_builder_capi.h"
#include "capi/lynx_view_capi.h"
#include "capi/lynx_view_client_capi.h"
#include "capi/lynx_windowless_renderer_capi.h"
#include "third_party/weak-node-api/headers/js_native_api.h"

static_assert(kRendererTypeSoftware == 0, "kRendererTypeSoftware must be 0");
static_assert(sizeof(lynx_task_t) == 16, "lynx_task_t ABI size mismatch");
static_assert(sizeof(lynx_pointer_event_t) == 120,
              "lynx_pointer_event_t ABI size mismatch");
static_assert(sizeof(lynx_key_event_t) == 56,
              "lynx_key_event_t ABI size mismatch");
static_assert(sizeof(lynx_windowless_ui_task_runner_config_t) == 32,
              "lynx_windowless_ui_task_runner_config_t ABI size mismatch");

static const void* const kRequiredSymbols[] = {
    reinterpret_cast<const void*>(&lynx_log_init),
    reinterpret_cast<const void*>(
        &lynx_windowless_renderer_create_with_finalizer),
    reinterpret_cast<const void*>(
        &lynx_windowless_renderer_bind_on_software_present),
    reinterpret_cast<const void*>(
        &lynx_windowless_renderer_bind_on_software_present_v2),
    reinterpret_cast<const void*>(&lynx_windowless_renderer_bind_on_post_task),
    reinterpret_cast<const void*>(&lynx_windowless_renderer_send_pointer_event),
    reinterpret_cast<const void*>(&lynx_windowless_renderer_send_key_event),
    reinterpret_cast<const void*>(
        &lynx_windowless_renderer_bind_show_text_input),
    reinterpret_cast<const void*>(&lynx_windowless_renderer_run_task),
    reinterpret_cast<const void*>(&lynx_windowless_renderer_release),
    reinterpret_cast<const void*>(&lynx_windowless_set_global_ui_task_runner),
    reinterpret_cast<const void*>(&lynx_windowless_run_ui_task),
    reinterpret_cast<const void*>(&lynx_view_builder_create),
    reinterpret_cast<const void*>(&lynx_view_builder_set_frame),
    reinterpret_cast<const void*>(&lynx_view_builder_set_screen_size),
    reinterpret_cast<const void*>(&lynx_view_builder_set_enable_js_runtime),
    reinterpret_cast<const void*>(&lynx_view_builder_set_icu_data_path),
    reinterpret_cast<const void*>(&lynx_view_builder_set_windowless_renderer),
    reinterpret_cast<const void*>(
        &lynx_view_builder_register_native_module),
    reinterpret_cast<const void*>(&lynx_view_builder_release),
    reinterpret_cast<const void*>(&lynx_view_client_create),
    reinterpret_cast<const void*>(&lynx_view_client_bind_on_received_error),
    reinterpret_cast<const void*>(&lynx_view_client_release),
    reinterpret_cast<const void*>(&lynx_view_add_client),
    reinterpret_cast<const void*>(&lynx_view_create),
    reinterpret_cast<const void*>(&lynx_view_release),
    reinterpret_cast<const void*>(&lynx_view_set_frame),
    reinterpret_cast<const void*>(&lynx_view_update_screen_metrics),
    reinterpret_cast<const void*>(&lynx_view_load_lynx_ml),
    reinterpret_cast<const void*>(&lynx_view_update_data),
    reinterpret_cast<const void*>(&lynx_template_data_create_from_json),
    reinterpret_cast<const void*>(&lynx_template_data_release),
    reinterpret_cast<const void*>(&lynx_update_meta_create),
    reinterpret_cast<const void*>(&lynx_update_meta_set_update_data),
    reinterpret_cast<const void*>(&lynx_update_meta_release),
    reinterpret_cast<const void*>(&napi_create_function_weak),
    reinterpret_cast<const void*>(&napi_create_uint32_weak),
    reinterpret_cast<const void*>(&napi_set_named_property_weak),
    reinterpret_cast<const void*>(&napi_get_cb_info_weak),
    reinterpret_cast<const void*>(&napi_get_value_string_utf8_weak),
};

int main() { return kRequiredSymbols[0] == nullptr ? 1 : 0; }
