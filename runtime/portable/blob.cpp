#include "blob.h"
#include <algorithm>
#include <array>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <folly/Unicode.h>
#include <stdexcept>
#include <string_view>
#include <sys/random.h>
#include <unicode/ucnv.h>

namespace jsi = facebook::jsi;
namespace {
constexpr size_t maxBlob = 4u << 20;

struct Bytes final : jsi::NativeState {
  std::string value;
  explicit Bytes(std::string bytes) : value(std::move(bytes)) {}
};

std::string randomUuid() {
  unsigned char b[16]{};
  size_t filled = 0;
  while (filled < sizeof(b)) {
    auto n = getrandom(b + filled, sizeof(b) - filled, 0);
    if (n < 0) {
      if (errno == EINTR) continue;
      throw std::runtime_error("System random source unavailable");
    }
    if (n == 0) throw std::runtime_error("System random source unavailable");
    filled += size_t(n);
  }
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  char out[37];
  std::snprintf(out, sizeof(out), "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
                b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
  return out;
}

std::string encodeBase64(std::string_view bytes) {
  static constexpr char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve((bytes.size() + 2) / 3 * 4);
  for (size_t i = 0; i < bytes.size(); i += 3) {
    uint32_t v = uint32_t(static_cast<unsigned char>(bytes[i])) << 16;
    if (i + 1 < bytes.size()) v |= uint32_t(static_cast<unsigned char>(bytes[i + 1])) << 8;
    if (i + 2 < bytes.size()) v |= uint32_t(static_cast<unsigned char>(bytes[i + 2]));
    out.push_back(table[(v >> 18) & 63]);
    out.push_back(table[(v >> 12) & 63]);
    out.push_back(i + 1 < bytes.size() ? table[(v >> 6) & 63] : '=');
    out.push_back(i + 2 < bytes.size() ? table[v & 63] : '=');
  }
  return out;
}

bool decodeBase64Strict(std::string_view input, std::string &output, size_t limit) {
  output.clear();
  if (input.empty()) return true;
  if (input.size() % 4 != 0) return false;
  size_t expected = input.size() / 4 * 3 - (input.ends_with('=') ? 1 : 0) - (input.ends_with("==") ? 1 : 0);
  if (expected > limit) return false;
  output.reserve(expected);
  auto val = [](unsigned char c) -> int {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
  };
  int buf = 0, bits = 0;
  size_t pad = 0;
  for (unsigned char c : input) {
    if (c == '=') {
      if (++pad > 2) return false;
      continue;
    }
    if (pad) return false;
    int v = val(c);
    if (v < 0) return false;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output.push_back(static_cast<char>((buf >> bits) & 0xff));
    }
  }
  return output.size() == expected;
}

jsi::Object makeBlob(jsi::Runtime &rt, std::string bytes, const std::string &type) {
  jsi::Object data(rt), collector(rt);
  data.setProperty(rt, "blobId", jsi::String::createFromAscii(rt, randomUuid()));
  data.setProperty(rt, "offset", 0);
  data.setProperty(rt, "size", double(bytes.size()));
  data.setProperty(rt, "type", jsi::String::createFromUtf8(rt, type));
  collector.setExternalMemoryPressure(rt, bytes.size());
  collector.setNativeState(rt, std::make_shared<Bytes>(std::move(bytes)));
  data.setProperty(rt, "__collector", std::move(collector));
  return data;
}

jsi::Object combine(jsi::Runtime &rt, const jsi::Array &parts) {
  std::string bytes;
  const auto count = parts.size(rt);
  if (count > 65536) throw jsi::JSError(rt, "Too many Blob parts");
  for (size_t i = 0; i < count; ++i) {
    auto part = parts.getValueAtIndex(rt, i).asObject(rt);
    auto type = part.getProperty(rt, "type").asString(rt).utf8(rt);
    auto data = part.getProperty(rt, "data");
    auto remaining = maxBlob - bytes.size();
    if (type == "bytes" && data.isObject() && data.asObject(rt).isArrayBuffer(rt)) {
      auto buffer = data.asObject(rt).getArrayBuffer(rt);
      if (buffer.size(rt) > remaining) throw jsi::JSError(rt, "Blob too large");
      if (buffer.size(rt)) bytes.append(reinterpret_cast<const char *>(buffer.data(rt)), buffer.size(rt));
      continue;
    }
    std::string value;
    if (type == "blob") value = blobBytes(rt, data.asObject(rt));
    else if (type == "string" && data.isString() && data.asString(rt).length(rt) <= remaining)
      value = data.asString(rt).utf8(rt);
    else throw jsi::JSError(rt, "Invalid or oversized Blob part");
    if (value.size() > remaining) throw jsi::JSError(rt, "Blob too large");
    bytes += value;
  }
  return makeBlob(rt, std::move(bytes), "");
}

jsi::String decode(jsi::Runtime &rt, std::string_view bytes, const std::string &encoding) {
  UErrorCode err = U_ZERO_ERROR;
  UConverter *conv = ucnv_open(encoding.empty() ? "UTF-8" : encoding.c_str(), &err);
  if (!conv || U_FAILURE(err)) {
    if (conv) ucnv_close(conv);
    err = U_ZERO_ERROR;
    conv = ucnv_open("UTF-8", &err);
  }
  if (conv && U_SUCCESS(err)) {
    const char *canonical = ucnv_getName(conv, &err);
    if (canonical && std::string_view(canonical) == "UTF-8" && bytes.starts_with("\xef\xbb\xbf"))
      bytes.remove_prefix(3);
    err = U_ZERO_ERROR;
    int32_t needed = ucnv_toUChars(conv, nullptr, 0, bytes.data(), int32_t(bytes.size()), &err);
    if (err == U_BUFFER_OVERFLOW_ERROR || U_SUCCESS(err)) {
      err = U_ZERO_ERROR;
      std::u16string result(size_t(std::max(0, needed)), u'\0');
      ucnv_toUChars(conv, result.data(), int32_t(result.size()), bytes.data(), int32_t(bytes.size()), &err);
      ucnv_close(conv);
      if (U_SUCCESS(err)) return jsi::String::createFromUtf16(rt, result);
    } else {
      ucnv_close(conv);
    }
  }
  const auto *p = reinterpret_cast<const unsigned char *>(bytes.data());
  const auto *end = p + bytes.size();
  std::string result;
  while (p < end) folly::appendCodePointToUtf8(folly::utf8ToCodePoint(p, end, true), result);
  return jsi::String::createFromUtf8(rt, result);
}
}

std::string blobBytes(jsi::Runtime &rt, const jsi::Object &data) {
  auto collector = data.getPropertyAsObject(rt, "__collector");
  if (!collector.hasNativeState<Bytes>(rt)) throw jsi::JSError(rt, "Invalid Blob");
  auto storage = collector.getNativeState<Bytes>(rt);
  auto offset = data.getProperty(rt, "offset").asNumber();
  auto size = data.getProperty(rt, "size").asNumber();
  if (!(offset >= 0 && size >= 0 && std::trunc(offset) == offset && std::trunc(size) == size &&
        offset + size <= storage->value.size()))
    throw jsi::JSError(rt, "Invalid Blob slice");
  return storage->value.substr(size_t(offset), size_t(size));
}

jsi::Object receivedBlob(jsi::Runtime &rt, const jsi::String &base64, const std::string &type) {
  auto encoded = base64.utf8(rt);
  std::string bytes;
  if (!decodeBase64Strict(encoded, bytes, maxBlob)) throw jsi::JSError(rt, "Invalid network Blob");
  return makeBlob(rt, std::move(bytes), type);
}

void installBlobs(jsi::Runtime &rt) {
  jsi::Object api(rt);
  api.setProperty(rt, "create", jsi::Function::createFromHostFunction(rt,
      jsi::PropNameID::forAscii(rt, "create"), 1,
      [](jsi::Runtime &rt, const auto &, const jsi::Value *args, size_t count) -> jsi::Value {
        if (count != 1) throw jsi::JSError(rt, "Expected Blob parts");
        return combine(rt, args[0].asObject(rt).asArray(rt));
      }));
  api.setProperty(rt, "read", jsi::Function::createFromHostFunction(rt,
      jsi::PropNameID::forAscii(rt, "read"), 2,
      [](jsi::Runtime &rt, const auto &, const jsi::Value *args, size_t count) -> jsi::Value {
        if (count != 2) throw jsi::JSError(rt, "Expected Blob and encoding");
        auto bytes = blobBytes(rt, args[0].asObject(rt));
        if (!args[1].isNull()) {
          auto encoding = args[1].asString(rt);
          if (encoding.length(rt) > 128) throw jsi::JSError(rt, "Invalid text encoding");
          return decode(rt, bytes, encoding.utf8(rt));
        }
        return jsi::String::createFromAscii(rt, encodeBase64(bytes));
      }));
  rt.global().setProperty(rt, "__unikitBlobs", std::move(api));
}
