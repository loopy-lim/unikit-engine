#include "desktop-picker.c"
#include <sys/resource.h>

static const char *race_target;
static const char *move_from, *move_to;
static gboolean fail_flush;
static gboolean fail_close;
static desktop_picker *closing;

int __real_fsync(int fd);
int __wrap_fsync(int fd) {
  if (fail_flush) {
    fail_flush = FALSE;
    errno = EIO;
    return -1;
  }
  if (race_target) {
    g_assert_false(g_file_test(race_target, G_FILE_TEST_EXISTS));
    g_assert_true(g_file_set_contents(race_target, "other", 5, NULL));
    race_target = NULL;
  }
  if (move_from) {
    g_assert_cmpint(g_rename(move_from, move_to), ==, 0);
    g_assert_cmpint(g_mkdir(move_from, 0700), ==, 0);
    move_from = NULL;
  }
  if (closing)
    g_atomic_int_set(&closing->closing, 1);
  return __real_fsync(fd);
}

gboolean __real_g_close(int fd, GError **error);
gboolean __wrap_g_close(int fd, GError **error) {
  gboolean ok = __real_g_close(fd, error);
  if (!fail_close)
    return ok;
  fail_close = FALSE;
  errno = EIO;
  return FALSE;
}

typedef struct {
  desktop_picker_status expected;
  const char *target;
  int calls;
  gboolean failed_copy;
} reply;

static void received(void *data, const desktop_picker_result *result) {
  reply *check = data;
  g_assert_cmpint(++check->calls, ==, 1);
  g_assert_cmpint(result->status, ==, check->expected);
  if (result->status != DESKTOP_PICKER_OK) {
    g_assert_cmpuint(result->file_count, ==, 0);
    g_assert_null(result->files);
    return;
  }
  g_assert_cmpuint(result->file_count, ==, 1);
  g_assert_cmpstr(result->files[0].uri, ==, check->target);
  g_autofree char *path = g_filename_from_uri(check->target, NULL, NULL);
  g_autofree char *name = g_path_get_basename(path);
  g_assert_cmpstr(result->files[0].name, ==, name);
  if (check->failed_copy)
    g_assert_cmpstr(result->files[0].error, ==, "Unable to create a new file");
  else
    g_assert_null(result->files[0].error);
}

static void select_target(desktop_picker *picker, const char *target, const char *second,
                          guint response, desktop_picker_status expected, gboolean failed_copy) {
  reply check = {.expected = expected, .target = target, .failed_copy = failed_copy};
  picker->active->request_path = g_strdup("/current");
  picker->active->callback = received;
  picker->active->user = &check;
  const char *uris[] = {target, second, NULL};
  GVariantBuilder results;
  g_variant_builder_init(&results, G_VARIANT_TYPE_VARDICT);
  g_variant_builder_add(&results, "{sv}", "uris", g_variant_new_strv(uris, -1));
  g_autoptr(GVariant) args = g_variant_ref_sink(g_variant_new("(ua{sv})", response, &results));
  on_portal_response(NULL, NULL, "/old", NULL, NULL, args, picker);
  g_assert_cmpint(check.calls, ==, 0);
  on_portal_response(NULL, NULL, "/current", NULL, NULL, args, picker);
  on_portal_response(NULL, NULL, "/current", NULL, NULL, args, picker);
  g_assert_cmpint(check.calls, ==, 1);
  g_assert_null(picker->active);
}

static void refused(desktop_picker *picker, const char *target) {
  select_target(picker, target, NULL, 0, DESKTOP_PICKER_OK, TRUE);
}

static void begin(desktop_picker *picker, const char *uri, gboolean valid) {
  picker_request *req = g_new0(picker_request, 1);
  req->mode = DESKTOP_PICKER_FILE;
  req->source = g_new0(copy_source, 1);
  req->source->fd = -1;
  req->source->uri = g_strdup(uri);
  g_assert_cmpint(prepare_copy(req->source), ==, valid);
  if (valid)
    picker->active = req;
  else
    free_request(NULL, req);
}

static void content(const char *file, const char *expected, size_t size) {
  g_autofree char *bytes = NULL;
  gsize length;
  g_assert_true(g_file_get_contents(file, &bytes, &length, NULL));
  g_assert_cmpmem(bytes, length, expected, size);
}

int main(void) {
  desktop_picker picker = {0};
  g_autofree char *root = g_dir_make_tmp("copy-XXXXXX", NULL);
  g_assert_nonnull(root);
  g_autofree char *source = g_build_filename(root, "source.txt", NULL);
  g_autofree char *target = g_build_filename(root, "한 copy.txt", NULL);
  g_autofree char *alias = g_build_filename(root, "alias", NULL);
  g_autofree char *fifo = g_build_filename(root, "fifo", NULL);
  g_autofree char *alias_uri = g_filename_to_uri(alias, NULL, NULL);
  g_autofree char *fifo_uri = g_filename_to_uri(fifo, NULL, NULL);
  g_autofree char *source_uri = g_filename_to_uri(source, NULL, NULL);
  g_autofree char *target_uri = g_filename_to_uri(target, NULL, NULL);
  g_autofree char *root_uri = g_filename_to_uri(root, NULL, NULL);
  g_autofree char *through_alias = g_strconcat(alias_uri, "/output.txt", NULL);
  g_autofree char *traversal = g_strconcat(root_uri, "/%2e%2e/demo", NULL);
  g_autofree char *nested = g_strconcat(root_uri, "/output.txt", NULL);
  g_autofree char *bad_query = g_strconcat(target_uri, "?x", NULL);
  g_autofree char *bad_octet = g_strconcat(target_uri, "%00", NULL);
  g_autofree char *bad_suffix = g_strconcat(target_uri, "/", NULL);
  g_assert_true(g_file_set_contents(source, "a\0b", 3, NULL));
  g_assert_cmpint(symlink(root, alias), ==, 0);
  g_assert_cmpint(mkfifo(fifo, 0600), ==, 0);
  const char *malformed[] = {"https://example.invalid/", "file://remote/output", traversal,
                             bad_query, bad_octet, bad_suffix};
  for (size_t i = 0; i < G_N_ELEMENTS(malformed); ++i) {
    begin(&picker, malformed[i], FALSE);
    begin(&picker, source_uri, TRUE);
    select_target(&picker, malformed[i], NULL, 0, DESKTOP_PICKER_INVALID_DATA, FALSE);
  }
  const char *blocked[] = {root_uri, fifo_uri, alias_uri, through_alias};
  for (size_t i = 0; i < G_N_ELEMENTS(blocked); ++i) {
    begin(&picker, blocked[i], FALSE);
    begin(&picker, source_uri, TRUE);
    refused(&picker, blocked[i]);
  }
  g_autofree char *output = g_filename_from_uri(nested, NULL, NULL);
  g_assert_false(g_file_test(output, G_FILE_TEST_EXISTS));
  begin(&picker, source_uri, TRUE);
  select_target(&picker, target_uri, NULL, 1, DESKTOP_PICKER_CANCELED, FALSE);
  begin(&picker, source_uri, TRUE);
  select_target(&picker, target_uri, NULL, 2, DESKTOP_PICKER_ERROR, FALSE);
  begin(&picker, source_uri, TRUE);
  select_target(&picker, target_uri, source_uri, 0, DESKTOP_PICKER_INVALID_DATA, FALSE);
  begin(&picker, source_uri, TRUE);
  refused(&picker, source_uri);
  begin(&picker, source_uri, TRUE);
  g_atomic_int_set(&picker.closing, 1);
  g_assert_false(copy_to_new_file(&picker, root, "한 copy.txt"));
  free_request(&picker, g_steal_pointer(&picker.active));
  g_atomic_int_set(&picker.closing, 0);
  content(source, "a\0b", 3);
  g_assert_false(g_file_test(target, G_FILE_TEST_EXISTS));
  g_assert_cmpint(symlink(source, target), ==, 0);
  begin(&picker, target_uri, FALSE);
  begin(&picker, source_uri, TRUE);
  refused(&picker, target_uri);
  g_assert_true(g_file_test(target, G_FILE_TEST_IS_SYMLINK));
  g_assert_cmpint(g_unlink(target), ==, 0);
  content(source, "a\0b", 3);
  g_assert_cmpint(symlink(output, target), ==, 0);
  begin(&picker, source_uri, TRUE);
  refused(&picker, target_uri);
  g_assert_true(g_file_test(target, G_FILE_TEST_IS_SYMLINK));
  g_assert_false(g_file_test(output, G_FILE_TEST_EXISTS));
  g_assert_cmpint(g_unlink(target), ==, 0);
  begin(&picker, source_uri, TRUE);
  g_assert_cmpint(g_rename(source, output), ==, 0);
  g_assert_true(g_file_set_contents(source, "new", 3, NULL));
  refused(&picker, target_uri);
  g_assert_false(g_file_test(target, G_FILE_TEST_EXISTS));
  content(output, "a\0b", 3);
  content(source, "new", 3);
  g_assert_cmpint(g_remove(output), ==, 0);
  begin(&picker, source_uri, TRUE);
  race_target = target;
  refused(&picker, target_uri);
  g_assert_null(race_target);
  content(target, "other", 5);
  g_assert_cmpint(g_remove(target), ==, 0);
  g_autofree char *moved = g_build_filename(root, "moved", NULL);
  g_autofree char *inside = g_strconcat(nested, "/file", NULL);
  g_assert_cmpint(g_mkdir(output, 0700), ==, 0);
  begin(&picker, source_uri, TRUE);
  move_from = output;
  move_to = moved;
  refused(&picker, inside);
  g_assert_null(move_from);
  g_assert_cmpint(g_rmdir(moved), ==, 0);
  g_autofree char *inner_path = g_build_filename(output, "file", NULL);
  g_autofree char *moved_path = g_build_filename(moved, "file", NULL);
  g_assert_true(g_file_set_contents(inner_path, "test", 4, NULL));
  begin(&picker, inside, TRUE);
  move_from = output;
  refused(&picker, target_uri);
  g_assert_null(move_from);
  g_assert_false(g_file_test(target, G_FILE_TEST_EXISTS));
  content(moved_path, "test", 4);
  g_assert_cmpint(g_remove(moved_path), ==, 0);
  g_assert_cmpint(g_rmdir(output), ==, 0);
  g_assert_cmpint(g_rmdir(moved), ==, 0);
  begin(&picker, source_uri, TRUE);
  fail_flush = TRUE;
  refused(&picker, target_uri);
  g_assert_false(fail_flush || g_file_test(target, G_FILE_TEST_EXISTS));
  begin(&picker, source_uri, TRUE);
  fail_close = TRUE;
  refused(&picker, target_uri);
  g_assert_false(fail_close || g_file_test(target, G_FILE_TEST_EXISTS));
  begin(&picker, source_uri, TRUE);
  closing = &picker;
  g_assert_false(copy_to_new_file(&picker, root, "한 copy.txt"));
  g_assert_true(g_atomic_int_get(&picker.closing));
  closing = NULL;
  g_atomic_int_set(&picker.closing, 0);
  g_assert_false(g_file_test(target, G_FILE_TEST_EXISTS));
  free_request(&picker, g_steal_pointer(&picker.active));
  content(source, "new", 3);
  begin(&picker, source_uri, TRUE);
  g_assert_cmpint(truncate(source, 2), ==, 0);
  refused(&picker, target_uri);
  g_assert_false(g_file_test(target, G_FILE_TEST_EXISTS));
  g_assert_cmpint(truncate(source, PICKER_COPY_LIMIT + 1), ==, 0);
  begin(&picker, source_uri, FALSE);
  g_assert_cmpint(truncate(source, PICKER_COPY_LIMIT), ==, 0);
  char limited[] = "/run/copy-XXXXXX";
  g_assert_nonnull(g_mkdtemp(limited));
  g_autofree char *full = g_build_filename(limited, "full", NULL);
  g_autofree char *full_uri = g_filename_to_uri(full, NULL, NULL);
  begin(&picker, source_uri, TRUE);
  refused(&picker, full_uri);
  g_assert_cmpint(g_rmdir(limited), ==, 0);
  struct rlimit original;
  g_assert_cmpint(getrlimit(RLIMIT_FSIZE, &original), ==, 0);
  struct rlimit small = {.rlim_cur = 70000, .rlim_max = original.rlim_max};
  g_assert_cmpint(setrlimit(RLIMIT_FSIZE, &small), ==, 0);
  begin(&picker, source_uri, TRUE);
  refused(&picker, target_uri);
  g_assert_cmpint(setrlimit(RLIMIT_FSIZE, &original), ==, 0);
  g_assert_false(g_file_test(target, G_FILE_TEST_EXISTS));
  begin(&picker, source_uri, TRUE);
  select_target(&picker, target_uri, NULL, 0, DESKTOP_PICKER_OK, FALSE);
  struct stat a, b;
  g_assert_cmpint(stat(source, &a), ==, 0);
  g_assert_cmpint(stat(target, &b), ==, 0);
  g_assert_cmpint(b.st_size, ==, PICKER_COPY_LIMIT);
  g_assert_cmpint(a.st_ino, !=, b.st_ino);
  g_assert_cmpint(b.st_mode & 0777, ==, 0600);
  g_assert_cmpint(truncate(source, 0), ==, 0);
  begin(&picker, source_uri, TRUE);
  refused(&picker, target_uri);
  g_assert_cmpint(stat(target, &b), ==, 0);
  g_assert_cmpint(b.st_size, ==, PICKER_COPY_LIMIT);
  g_assert_cmpint(g_remove(target), ==, 0);
  begin(&picker, source_uri, TRUE);
  select_target(&picker, target_uri, NULL, 0, DESKTOP_PICKER_OK, FALSE);
  content(source, "", 0);
  content(target, "", 0);
  g_assert_cmpint(g_unlink(alias), ==, 0);
  g_assert_cmpint(g_unlink(fifo), ==, 0);
  g_assert_cmpint(g_remove(source), ==, 0);
  g_assert_cmpint(g_remove(target), ==, 0);
  g_assert_cmpint(g_rmdir(root), ==, 0);
  puts("PICKER_COPY_OK");
}
