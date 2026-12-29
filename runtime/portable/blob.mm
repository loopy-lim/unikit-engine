#import <Foundation/Foundation.h>
#include "blob.h"
#include <cmath>
#include <folly/Unicode.h>

namespace jsi = facebook::jsi;
namespace {
constexpr size_t maxBlob = 4u << 20;
struct Bytes final : jsi::NativeState {
  std::string value;
  explicit Bytes(std::string bytes) : value(std::move(bytes)) {}
};

jsi::Object makeBlob(jsi::Runtime &rt, std::string bytes, const std::string &type) {
  jsi::Object data(rt), collector(rt);
  data.setProperty(rt, "blobId", jsi::String::createFromAscii(rt, NSUUID.UUID.UUIDString.UTF8String));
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
  auto charset = CFStringConvertIANACharSetNameToEncoding((__bridge CFStringRef)[NSString stringWithUTF8String:encoding.c_str()]);
  if (charset == kCFStringEncodingInvalidId) charset = kCFStringEncodingUTF8;
  if (charset == kCFStringEncodingUTF8 && bytes.starts_with("\xef\xbb\xbf")) bytes.remove_prefix(3);
  NSString *text = [[NSString alloc] initWithBytes:bytes.data() length:bytes.size()
                                         encoding:CFStringConvertEncodingToNSStringEncoding(charset)];
  if (text) {
    std::u16string result(text.length, 0);
    [text getCharacters:reinterpret_cast<unichar *>(result.data()) range:NSMakeRange(0, text.length)];
    return jsi::String::createFromUtf16(rt, result);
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
        offset + size <= storage->value.size())) throw jsi::JSError(rt, "Invalid Blob slice");
  return storage->value.substr(size_t(offset), size_t(size));
}

jsi::Object receivedBlob(jsi::Runtime &rt, const jsi::String &base64, const std::string &type) {
  auto encoded = base64.utf8(rt);
  auto data = [NSData dataWithBytesNoCopy:encoded.data() length:encoded.size() freeWhenDone:NO];
  auto decoded = [[NSData alloc] initWithBase64EncodedData:data options:0];
  if (!decoded || decoded.length > maxBlob) throw jsi::JSError(rt, "Invalid network Blob");
  std::string bytes;
  if (decoded.length) bytes.assign(static_cast<const char *>(decoded.bytes), decoded.length);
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
        auto data = [NSData dataWithBytesNoCopy:bytes.data() length:bytes.size() freeWhenDone:NO];
        return jsi::String::createFromAscii(rt, [data base64EncodedStringWithOptions:0].UTF8String);
      }));
  rt.global().setProperty(rt, "__unikitBlobs", std::move(api));
}
