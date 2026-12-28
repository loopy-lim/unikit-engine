#include "desktop-picker.c"
#include <glib/gstdio.h>

typedef struct {
  const char *expected;
  int calls;
} check;

static void received(void *user, const desktop_picker_result *result) {
  check *test = user;
  test->calls++;
  if (!test->expected) {
    g_assert_cmpint(result->status, ==, DESKTOP_PICKER_INVALID_DATA);
    g_assert_cmpuint(result->file_count, ==, 0);
    g_assert_null(result->files);
    return;
  }
  g_assert_cmpint(result->status, ==, DESKTOP_PICKER_OK);
  g_assert_cmpuint(result->file_count, ==, 1);
  g_assert_cmpstr(result->files[0].uri, ==, test->expected);
  g_assert_null(result->files[0].name);
  g_assert_null(result->files[0].mime_type);
  g_assert_false(result->files[0].has_size);
}

static void respond(desktop_picker_mode mode, const char *first, const char *second, const char *expected) {
  check test = {.expected = expected};
  desktop_picker picker = {.active = g_new0(picker_request, 1)};
  picker.active->mode = mode;
  picker.active->request_path = g_strdup("/request");
  picker.active->callback = received;
  picker.active->user = &test;
  const char *uris[] = {first, second, NULL};
  GVariantBuilder results;
  g_variant_builder_init(&results, G_VARIANT_TYPE_VARDICT);
  g_variant_builder_add(&results, "{sv}", "uris", g_variant_new_strv(uris, -1));
  GVariant *args = g_variant_ref_sink(g_variant_new("(ua{sv})", 0u, &results));
  on_portal_response(NULL, NULL, "/retired", NULL, NULL, args, &picker);
  g_assert_cmpint(test.calls, ==, 0);
  on_portal_response(NULL, NULL, "/request", NULL, NULL, args, &picker);
  g_assert_cmpint(test.calls, ==, 1);
  g_assert_null(picker.active);
  g_variant_unref(args);
}

int main(void) {
  g_autofree char *directory = g_dir_make_tmp("picker-XXXXXX", NULL);
  g_assert_nonnull(directory);
  g_autofree char *file = g_build_filename(directory, "item", NULL);
  g_assert_true(g_file_set_contents(file, "", 0, NULL));
  g_autofree char *folder_uri = g_filename_to_uri(directory, NULL, NULL);
  g_autofree char *file_uri = g_filename_to_uri(file, NULL, NULL);
  g_autofree char *parent = g_strconcat(folder_uri, "/%2e%2e", NULL);
  respond(DESKTOP_PICKER_DIRECTORY, folder_uri, NULL, folder_uri);
  respond(DESKTOP_PICKER_DIRECTORY, folder_uri, folder_uri, NULL);
  respond(DESKTOP_PICKER_DIRECTORY, file_uri, NULL, NULL);
  respond(DESKTOP_PICKER_DIRECTORY, parent, NULL, NULL);
  respond(DESKTOP_PICKER_DIRECTORY, "file://remote/", NULL, NULL);
  respond(DESKTOP_PICKER_FILE, folder_uri, NULL, NULL);
  respond(DESKTOP_PICKER_FILES, file_uri, folder_uri, NULL);
  g_assert_cmpint(g_remove(file), ==, 0);
  g_assert_cmpint(g_rmdir(directory), ==, 0);
  respond(DESKTOP_PICKER_DIRECTORY, folder_uri, NULL, NULL);
  puts("PICKER_RESPONSE_OK");
}
