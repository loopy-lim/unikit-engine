#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

typedef char *(*manifest_fn)(void);
typedef char *(*invoke_fn)(const char *, const char *);
typedef void (*free_fn)(char *);

static int valid_regular_path(const char *path) {
  if (!path || path[0] != '/' || strlen(path) > 4096) return 0;
  struct stat st;
  return lstat(path, &st) == 0 && S_ISREG(st.st_mode);
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "Usage: unikit-swift-runner --manifest <dylib> | --invoke <dylib> <method> [argsJson]\n");
    return 2;
  }
  const char *mode = argv[1];
  const char *path = argv[2];
  if (!valid_regular_path(path)) {
    fprintf(stderr, "Invalid Swift module path\n");
    return 3;
  }
  void *handle = dlopen(path, RTLD_NOW | RTLD_LOCAL);
  if (!handle) {
    const char *err = dlerror();
    fprintf(stderr, "%s\n", err ? err : "dlopen failed");
    return 4;
  }
  manifest_fn manifest = (manifest_fn)dlsym(handle, "unikit_swift_manifest");
  invoke_fn invoke = (invoke_fn)dlsym(handle, "unikit_swift_invoke");
  free_fn release = (free_fn)dlsym(handle, "unikit_swift_free");
  if (!manifest || !invoke || !release) {
    fprintf(stderr, "Missing unikit_swift_* symbols\n");
    dlclose(handle);
    return 5;
  }
  int status = 0;
  if (strcmp(mode, "--manifest") == 0 && argc == 3) {
    char *out = manifest();
    if (!out) {
      status = 6;
    } else {
      fputs(out, stdout);
      fputc('\n', stdout);
      release(out);
    }
  } else if (strcmp(mode, "--invoke") == 0 && (argc == 4 || argc == 5)) {
    const char *args = argc == 5 ? argv[4] : "{}";
    char *out = invoke(argv[3], args);
    if (!out) {
      status = 6;
    } else {
      fputs(out, stdout);
      fputc('\n', stdout);
      release(out);
    }
  } else {
    fprintf(stderr, "Invalid arguments\n");
    status = 2;
  }
  fflush(stdout);
  dlclose(handle);
  return status;
}
