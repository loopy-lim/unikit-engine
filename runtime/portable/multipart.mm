#import <Foundation/Foundation.h>
#include "multipart.h"
#include "blob.h"
#include <fcntl.h>
#include <stdexcept>
#include <string_view>
#include <sys/stat.h>
#include <unistd.h>

namespace jsi = facebook::jsi;

namespace {
constexpr size_t maxBody = 1024 * 1024;
constexpr size_t maxHeader = 16384;

void require(bool valid) {
  if (!valid) throw std::invalid_argument("Invalid multipart form data");
}

std::string text(jsi::Runtime &rt, const jsi::Value &value, size_t limit) {
  require(value.isString());
  auto string = value.asString(rt);
  require(string.length(rt) <= limit);
  size_t bytes = 0;
  bool high = false;
  auto count = [&](bool ascii, const void *data, size_t size) {
    if (ascii) {
      require(!high);
      bytes += size;
      return;
    }
    for (size_t i = 0; i < size; ++i) {
      auto c = static_cast<const char16_t *>(data)[i];
      require(high == (c >= 0xdc00 && c <= 0xdfff));
      bytes += high || c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
      high = c >= 0xd800 && c <= 0xdbff;
    }
  };
  string.getStringData(rt, count);
  require(!high && bytes <= limit);
  return string.utf8(rt);
}

void checkHeader(std::string_view value) {
  for (unsigned char c : value) require(c >= 32 && c != 127);
}

std::string_view dispositionName(std::string_view value) {
  checkHeader(value);
  constexpr std::string_view prefix = "form-data; name=\"";
  constexpr std::string_view filename = "; filename=\"";
  require(value.starts_with(prefix) && value.find('\\') == value.npos);
  value.remove_prefix(prefix.size());
  auto end = value.find('"');
  require(end != value.npos);
  auto name = value.substr(0, end);
  value.remove_prefix(end + 1);
  if (value.empty()) return name;
  require(value.starts_with(filename));
  value.remove_prefix(filename.size());
  require(value.ends_with('"') && value.find('"') == value.size() - 1 && value.find('/') == value.npos);
  return name;
}

int hex(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  throw std::invalid_argument("Invalid multipart URI escape");
}

std::string unescape(std::string_view value, size_t limit) {
  std::string result;
  for (size_t i = 0; i < value.size(); ++i) {
    require(result.size() < limit);
    char c = value[i];
    if (c == '%') {
      require(i + 2 < value.size());
      c = char(hex(value[i + 1]) * 16 + hex(value[i + 2]));
      i += 2;
    }
    result += c;
  }
  return result;
}

std::string uriBytes(std::string_view uri, const std::string &root, size_t limit) {
  if (uri.starts_with("data:")) {
    auto comma = uri.find(',');
    require(comma <= maxHeader);
    auto meta = uri.substr(0, comma);
    checkHeader(meta);
    auto payload = uri.substr(comma + 1);
    if (!meta.ends_with(";base64")) return unescape(payload, limit);
    auto encoded = unescape(payload, (limit + 2) / 3 * 4);
    if (encoded.empty()) return {};
    require(encoded.size() % 4 == 0);
    size_t size = encoded.size() / 4 * 3 - encoded.ends_with('=') - encoded.ends_with("==");
    require(size <= limit);
    NSData *data = [NSData dataWithBytes:encoded.data() length:encoded.size()];
    NSData *decoded = [[NSData alloc] initWithBase64EncodedData:data options:0];
    require(decoded && decoded.length == size);
    return {static_cast<const char *>(decoded.bytes), size};
  }

  constexpr std::string_view prefix = "file:///assets/";
  require(uri.starts_with(prefix) && !root.empty() && root.front() == '/');
  auto relative = unescape(uri.substr(prefix.size()), PATH_MAX);
  checkHeader(relative);
  require(relative.find_first_of("\\?#") == relative.npos);
  std::string_view path = relative;
  while (true) {
    auto slash = path.find('/');
    auto part = path.substr(0, slash);
    require(!part.empty() && part != "." && part != "..");
    if (slash == path.npos) break;
    path.remove_prefix(slash + 1);
  }
  struct File {
    int fd;
    ~File() { if (fd >= 0) close(fd); }
  } file{open((root + "/" + relative).c_str(), O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW_ANY)};
  struct stat info{};
  require(file.fd >= 0 && fstat(file.fd, &info) == 0 && S_ISREG(info.st_mode) && size_t(info.st_size) <= limit);
  std::string result(size_t(info.st_size), '\0');
  for (size_t i = 0; i < result.size();) {
    auto count = read(file.fd, result.data() + i, result.size() - i);
    require(count > 0);
    i += count;
  }
  return result;
}

std::string partBytes(jsi::Runtime &rt, const jsi::Object &part, const std::string &root, size_t limit) {
  auto string = part.getProperty(rt, "string");
  auto uri = part.getProperty(rt, "uri");
  auto blob = part.getProperty(rt, "blob");
  auto data = part.getProperty(rt, "_data");
  require(string.isUndefined() + uri.isUndefined() + blob.isUndefined() + data.isUndefined() == 3);
  if (!string.isUndefined()) return text(rt, string, limit);
  if (!uri.isUndefined()) return uriBytes(text(rt, uri, maxHeader + 1 + 3 * limit), root, limit);
  if (blob.isUndefined()) blob = std::move(data);
  require(blob.isObject());
  auto object = blob.asObject(rt);
  auto size = object.getProperty(rt, "size");
  require(size.isNumber() && size.getNumber() >= 0 && size.getNumber() <= limit);
  auto result = blobBytes(rt, object);
  require(result.size() == size.getNumber());
  return result;
}
}

std::pair<std::string, std::string> encodeMultipart(jsi::Runtime &rt, const jsi::Array &parts,
                                                    const std::string &assetRoot) {
  std::string boundary = NSUUID.UUID.UUIDString.UTF8String;
  auto closing = "--" + boundary + "--\r\n";
  std::string body;
  const auto count = parts.size(rt);
  require(count <= maxBody / boundary.size());
  for (size_t i = 0; i < count; ++i) @autoreleasepool {
    auto value = parts.getValueAtIndex(rt, i);
    require(value.isObject());
    auto part = value.asObject(rt);
    auto fields = part.getProperty(rt, "headers");
    require(fields.isObject());
    auto headers = fields.asObject(rt);
    auto disposition = text(rt, headers.getProperty(rt, "content-disposition"), maxHeader);
    auto name = dispositionName(disposition);
    auto field = part.getProperty(rt, "fieldName");
    if (!field.isUndefined()) require(text(rt, field, maxHeader) == name);
    auto start = "--" + boundary + "\r\nContent-Disposition: " + disposition + "\r\n";
    auto type = headers.getProperty(rt, "content-type");
    if (!type.isUndefined()) {
      auto mime = text(rt, type, maxHeader);
      checkHeader(mime);
      if (!mime.empty()) start += "Content-Type: " + mime + "\r\n";
    }
    start += "\r\n";
    auto overhead = body.size() + start.size() + 2 + closing.size();
    require(overhead <= maxBody);
    auto content = partBytes(rt, part, assetRoot, maxBody - overhead);
    require(content.size() <= maxBody - overhead);
    body += start;
    body += content;
    body += "\r\n";
  }
  body += closing;
  return {std::move(body), "multipart/form-data; boundary=" + boundary};
}
