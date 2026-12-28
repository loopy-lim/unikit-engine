#include "hermes-update.h"
#import <Foundation/Foundation.h>
#include <fcntl.h>
#include <filesystem>
#include <hermes/hermes.h>
#include <sodium.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

namespace {
constexpr size_t header = 48;
constexpr size_t offset = header + crypto_sign_BYTES;
constexpr size_t limit = 32u << 20;

struct File {
  int fd;
  ~File() { if (fd >= 0) close(fd); }
};

struct Lock {
  File file;
  explicit Lock(const std::string &dir) : file{open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW)} {
    if (file.fd < 0 || flock(file.fd, LOCK_EX) != 0) throw std::runtime_error("Cannot lock Hermes updates");
  }
};

std::string readUpdate(const std::string &path, bool consume = false) {
  File file{open(path.c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK)};
  if (file.fd < 0 && errno == ENOENT) return {};
  struct stat info;
  if (file.fd < 0 || fstat(file.fd, &info) || !S_ISREG(info.st_mode)) throw std::runtime_error("Invalid update file");
  if (consume && unlink(path.c_str())) throw std::runtime_error("Cannot claim Hermes update");
  if (info.st_size <= 0 || info.st_size > limit) throw std::runtime_error("Invalid update size");
  std::string data(info.st_size, '\0');
  for (size_t pos = 0; pos < data.size();) {
    auto n = read(file.fd, data.data() + pos, data.size() - pos);
    if (n <= 0) throw std::runtime_error("Cannot read Hermes update");
    pos += n;
  }
  return data;
}
}

uint64_t HermesUpdate::verify(const std::string &bytes) const {
  if (bytes.size() < offset + 128 || !bytes.starts_with("UKHBC001") || bytes.compare(16, 32, runtime))
    throw std::runtime_error("Incompatible Hermes update");
  uint64_t version;
  memcpy(&version, bytes.data() + 8, sizeof(version));
  auto data = reinterpret_cast<const unsigned char *>(bytes.data());
  unsigned char message[header + crypto_hash_sha256_BYTES];
  memcpy(message, data, header);
  crypto_hash_sha256(message + header, data + offset, bytes.size() - offset);
  if (!version || version > 9007199254740991ULL || crypto_sign_verify_detached(data + header, message, sizeof(message),
      reinterpret_cast<const unsigned char *>(publicKey.data()))) throw std::runtime_error("Invalid Hermes update signature");
  auto api = facebook::jsi::castInterface<facebook::hermes::IHermesRootAPI>(facebook::hermes::makeHermesRootAPI());
  if (!api || !api->hermesBytecodeSanityCheck(data + offset, bytes.size() - offset))
    throw std::runtime_error("Invalid Hermes bytecode");
  return version;
}

uint64_t HermesUpdate::activeVersion() const {
  auto active = readUpdate(directory + "/active.ukhbc");
  return active.empty() ? 0 : verify(active);
}

std::optional<std::string> HermesUpdate::select(const std::string &storage) {
  auto bundle = NSBundle.mainBundle;
  NSString *key = [bundle objectForInfoDictionaryKey:@"UniKitUpdateKey"];
  if (!key) return {};
  NSString *id = [bundle objectForInfoDictionaryKey:@"UniKitRuntime"];
  NSData *decoded = [[NSData alloc] initWithBase64EncodedString:key options:0];
  runtime.resize(32);
  if (sodium_init() < 0 || decoded.length != crypto_sign_PUBLICKEYBYTES || id.length != 64 ||
      sodium_hex2bin(reinterpret_cast<unsigned char *>(runtime.data()), 32, id.UTF8String, 64, nullptr, nullptr, nullptr))
    throw std::runtime_error("Invalid Hermes update configuration");
  publicKey.assign(static_cast<const char *>(decoded.bytes), decoded.length);
  directory = std::filesystem::path(storage).parent_path() / "updates" / id.UTF8String;
  if (!std::filesystem::exists(directory)) return {};
  Lock lock(directory);
  std::string active;
  uint64_t version = 0;
  try {
    active = readUpdate(directory + "/active.ukhbc");
    if (!active.empty()) version = verify(active);
  } catch (const std::exception &e) {
    fprintf(stderr, "Rejected active update, using built-in HBC: %s\n", e.what());
    return {};
  }
  auto pending = readUpdate(directory + "/pending.ukhbc", true);
  if (!pending.empty()) {
    auto next = verify(pending);
    if (next > version) {
      version = next;
      trial = std::move(pending);
    }
  }
  if (!version) return {};
  fprintf(stderr, "UniKit: HBC update %llu%s\n", version, trial.empty() ? "" : " (trial)");
  return (trial.empty() ? active : trial).substr(offset);
}

void HermesUpdate::confirm() {
  if (trial.empty()) return;
  Lock lock(directory);
  if (verify(trial) <= activeVersion()) return;
  auto path = directory + "/active.ukhbc";
  auto data = [NSData dataWithBytesNoCopy:trial.data() length:trial.size() freeWhenDone:NO];
  if (![data writeToFile:[NSString stringWithUTF8String:path.c_str()] atomically:YES])
    throw std::runtime_error("Cannot confirm Hermes update");
}
