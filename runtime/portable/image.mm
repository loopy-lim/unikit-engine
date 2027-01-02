#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#include "host.h"
#include <algorithm>
#include <atomic>
#include <filesystem>
#include <include/core/SkBitmap.h>

namespace {
constexpr size_t maxBytes = 16 * 1024 * 1024;
NSData *readImage(const std::string &root, const std::string &uri) {
  if (uri.empty() || uri.size() > maxBytes || uri.find('\0') != std::string::npos) return nil;
  for (auto prefix : {"data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,", "data:image/gif;base64,"}) {
    if (!uri.starts_with(prefix)) continue;
    auto start = strlen(prefix);
    NSData *encoded = [NSData dataWithBytes:uri.data() + start length:uri.size() - start];
    return [[NSData alloc] initWithBase64EncodedData:encoded options:0];
  }
  constexpr std::string_view prefix = "file:///assets/";
  if (!uri.starts_with(prefix) || root.empty()) return nil;
  namespace fs = std::filesystem;
  std::error_code error;
  fs::path relative = uri.substr(prefix.size());
  if (relative.is_absolute()) return nil;
  for (const auto &part : relative) if (part == ".." || part == ".") return nil;
  auto path = fs::path(root) / relative;
  if (fs::canonical(path, error) != path || error || !fs::is_regular_file(path, error) ||
      fs::file_size(path, error) > maxBytes || error) return nil;
  return [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:path.c_str()]];
}

NSString *imageType(NSString *mime) {
  return @{@"image/png": @"public.png", @"image/jpeg": @"public.jpeg", @"image/webp": @"org.webmproject.webp",
           @"image/gif": @"com.compuserve.gif"}[mime ?: @""];
}

sk_sp<SkImage> decodeFrame(CGImageSourceRef source, size_t index, size_t w, size_t h) {
  CGImageRef image = CGImageSourceCreateImageAtIndex(source, index, nullptr);
  if (!image) return nullptr;
  const size_t iw = CGImageGetWidth(image), ih = CGImageGetHeight(image);
  if (!iw || !ih || iw > 4096 || ih > 4096) {
    CGImageRelease(image);
    return nullptr;
  }
  SkBitmap pixels;
  if (!pixels.tryAllocPixels(SkImageInfo::Make(w, h, kBGRA_8888_SkColorType, kPremul_SkAlphaType))) {
    CGImageRelease(image);
    return nullptr;
  }
  auto space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  auto context = CGBitmapContextCreate(pixels.getPixels(), w, h, 8, pixels.rowBytes(), space,
      uint32_t(kCGBitmapByteOrder32Little) | uint32_t(kCGImageAlphaPremultipliedFirst));
  CGColorSpaceRelease(space);
  if (context) {
    CGContextSetBlendMode(context, kCGBlendModeCopy);
    CGContextDrawImage(context, CGRectMake(0, 0, w, h), image);
    CGContextRelease(context);
  }
  CGImageRelease(image);
  if (!context) return nullptr;
  pixels.setImmutable();
  return SkImages::RasterFromBitmap(pixels);
}

int frameDelay(NSDictionary *props) {
  double delay = 0;
  NSDictionary *gif = props[(__bridge NSString *)kCGImagePropertyGIFDictionary];
  if ([gif isKindOfClass:NSDictionary.class]) {
    delay = [gif[(__bridge NSString *)kCGImagePropertyGIFUnclampedDelayTime] doubleValue];
    if (!(delay > 0)) delay = [gif[(__bridge NSString *)kCGImagePropertyGIFDelayTime] doubleValue];
  }
  if (!(delay > 0)) {
    for (NSString *key in @[@"{WebP}", @"{GIF}", @"{PNG}"]) {
      NSDictionary *meta = props[key];
      if (![meta isKindOfClass:NSDictionary.class]) continue;
      delay = [meta[@"UnclampedDelayTime"] doubleValue];
      if (!(delay > 0)) delay = [meta[@"DelayTime"] doubleValue];
      if (delay > 0) break;
    }
  }
  if (!(delay > 0)) delay = 0.1;
  return int(std::clamp(delay * 1000.0, 1.0, 60000.0));
}

DecodedImage decodeImage(NSData *data, NSString *expected) {
  @autoreleasepool {
    if (!data.length || data.length > maxBytes) return {};
    auto source = CGImageSourceCreateWithData((__bridge CFDataRef)data, nullptr);
    if (!source) return {};
    NSString *type = (__bridge NSString *)CGImageSourceGetType(source);
    NSDictionary *props = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, nullptr));
    auto w = [props[(__bridge NSString *)kCGImagePropertyPixelWidth] unsignedLongValue];
    auto h = [props[(__bridge NSString *)kCGImagePropertyPixelHeight] unsignedLongValue];
    bool supported = expected ? [type isEqualToString:expected] :
        [@[@"public.png", @"public.jpeg", @"org.webmproject.webp", @"com.compuserve.gif"] containsObject:type];
    const size_t count = CGImageSourceGetCount(source);
    if (!supported || !w || !h || w > 4096 || h > 4096 || !count || count > 256 ||
        CGImageSourceGetStatus(source) != kCGImageStatusComplete ||
        uint64_t(w) * h * count > (64ull << 20) / 4) {
      CFRelease(source);
      return {};
    }
    if (count == 1) {
      auto image = decodeFrame(source, 0, w, h);
      CFRelease(source);
      return {image, nullptr};
    }
    auto animation = std::make_shared<ImageAnimation>();
    animation->frames.reserve(count);
    animation->durations.reserve(count);
    for (size_t i = 0; i < count; ++i) {
      auto frame = decodeFrame(source, i, w, h);
      if (!frame) {
        CFRelease(source);
        return {};
      }
      NSDictionary *frameProps = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, i, nullptr));
      animation->frames.push_back(std::move(frame));
      animation->durations.push_back(frameDelay(frameProps));
    }
    CFRelease(source);
    return {animation->frames.front(), animation};
  }
}

NSURL *remoteURL(const std::string &uri) {
  if (uri.size() > 8192 || (!uri.starts_with("https://") && !uri.starts_with("http://"))) return nil;
  for (unsigned char c : uri) if (c <= 32 || c == 127 || c == '\\') return nil;
  NSString *raw = [NSString stringWithUTF8String:uri.c_str()];
  if (!raw) return nil;
  NSURL *url = [NSURL URLWithString:raw encodingInvalidCharacters:NO];
  if (!url.host.length || url.user || url.password || (url.port && (!url.port.intValue || url.port.integerValue > 65535))) return nil;
  if (uri.starts_with("https://")) return url;
  const char *allowed = getenv("UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT");
  if (!allowed || !url.port || std::to_string(url.port.integerValue) != allowed) return nil;
  auto authority = uri.substr(7, uri.find_first_of("/?#", 7) - 7);
  return authority == std::string("127.0.0.1:") + allowed || authority == std::string("[::1]:") + allowed ? url : nil;
}
}

DecodedImage Scene::decode(const std::string &uri) const {
  return decodeImage(readImage(assetRoot, uri), nil);
}

@interface ImageReceiver : NSObject <NSURLSessionDataDelegate> {
 @public
  std::atomic_bool finished;
  std::function<void()> wake;
  sk_sp<SkImage> pixels;
  std::shared_ptr<ImageAnimation> animation;
 @private
  NSMutableData *bytes;
  NSString *type;
}
@end

@implementation ImageReceiver
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
    completionHandler:(void (^)(NSURLRequest *))complete {
  complete(nil);
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    didReceiveChallenge:(NSURLAuthenticationChallenge *)challenge
    completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))complete {
  BOOL trust = [challenge.protectionSpace.authenticationMethod isEqualToString:NSURLAuthenticationMethodServerTrust];
  complete(trust ? NSURLSessionAuthChallengePerformDefaultHandling : NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response
    completionHandler:(void (^)(NSURLSessionResponseDisposition))complete {
  auto http = (NSHTTPURLResponse *)response;
  NSString *mime = [[http valueForHTTPHeaderField:@"Content-Type"] componentsSeparatedByString:@";"].firstObject;
  type = imageType([mime.lowercaseString stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet]);
  if (http.statusCode == 200 && type && response.expectedContentLength <= int64_t(maxBytes)) bytes = [NSMutableData data];
  complete(bytes ? NSURLSessionResponseAllow : NSURLSessionResponseCancel);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)chunk {
  if (!bytes || chunk.length > maxBytes - bytes.length) {
    bytes = nil;
    [task cancel];
  } else [bytes appendData:chunk];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  if (!error && bytes) {
    auto decoded = decodeImage(bytes, type);
    pixels = std::move(decoded.image);
    animation = std::move(decoded.animation);
  }
  bytes = nil;
  finished.store(true);
  if (wake) wake();
}
@end

NSMutableURLRequest *imageRequestURL(const ImageFetch &source) {
  NSURL *url = remoteURL(source.uri);
  if (!url || source.method.size() > 16 || source.body.size() > (1u << 20) || source.headers.size() > 64) return nil;
  std::string method = source.method.empty() ? "GET" : source.method;
  bool bodyAllowed = method == "POST" || method == "PUT" || method == "PATCH";
  if (!bodyAllowed && (method != "GET" && method != "HEAD" && method != "DELETE")) return nil;
  if (!bodyAllowed && !source.body.empty()) return nil;
  auto nsString = [](const std::string &text) {
    return [[NSString alloc] initWithBytes:text.data() length:text.size() encoding:NSUTF8StringEncoding] ?: @"";
  };
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url
      cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:15];
  request.HTTPMethod = nsString(method);
  if (!source.body.empty())
    request.HTTPBody = [NSData dataWithBytes:source.body.data() length:source.body.size()];
  NSMutableSet<NSString *> *seen = [NSMutableSet set];
  size_t total = 0;
  auto valid = [](const std::string &text, size_t limit) {
    if (text.empty() || text.size() > limit) return false;
    for (unsigned char c : text) if (c < 0x20 || c == 0x7f) return false;
    return true;
  };
  bool https = source.uri.starts_with("https://");
  for (const auto &[rawName, value] : source.headers) {
    if (!valid(rawName, 256) || value.size() > 4096 || (!value.empty() && !valid(value, 4096))) return nil;
    total += rawName.size() + value.size();
    if (total > 16384) return nil;
    NSString *name = [nsString(rawName) lowercaseString];
    if ([seen containsObject:name]) return nil;
    if (name.length == 0 || [name hasPrefix:@"proxy-"] ||
        [@[@"host", @"connection", @"content-length", @"transfer-encoding", @"te", @"trailer", @"upgrade",
           @"keep-alive", @"expect", @"accept-encoding", @"content-encoding", @"cookie", @"cookie2",
           @"__proto__"] containsObject:name] ||
        ([name isEqualToString:@"authorization"] && !https))
      return nil;
    [seen addObject:name];
    [request setValue:nsString(value) forHTTPHeaderField:name];
  }
  return request;
}

struct RemoteImage::Transfer {
  ImageReceiver *receiver = [ImageReceiver new];
  NSURLSession *session;
  Transfer(NSMutableURLRequest *request, const std::function<void()> &notify) {
    receiver->wake = notify;
    auto config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    config.HTTPCookieStorage = nil;
    config.URLCredentialStorage = nil;
    config.URLCache = nil;
    config.connectionProxyDictionary = @{};
    config.timeoutIntervalForResource = 15;
    session = [NSURLSession sessionWithConfiguration:config delegate:receiver delegateQueue:nil];
    [[session dataTaskWithRequest:request] resume];
  }
  ~Transfer() { [session invalidateAndCancel]; }
};

std::shared_ptr<RemoteImage> Scene::request(const ImageFetch &source) {
  auto key = encodeImageFetch(source);
  if (!imageRequestURL(source)) return {};
  if (requestFrame) requestFrame();
  auto &slot = downloads[key];
  if (auto existing = slot.lock(); existing && (!existing->done || existing->pixels)) return existing;
  auto image = std::make_shared<RemoteImage>();
  image->request = source;
  slot = image;
  return image;
}

void Scene::pollDownloads() {
  std::erase_if(downloads, [](const auto &entry) { return entry.second.expired(); });
  int active = 0;
  for (auto &[uri, weak] : downloads) {
    auto image = weak.lock();
    if (!image->transfer) continue;
    auto receiver = image->transfer->receiver;
    if (!receiver->finished.load()) {
      ++active;
      continue;
    }
    image->pixels = receiver->pixels;
    image->animation = receiver->animation;
    image->done = true;
    image->transfer.reset();
  }
  for (auto &[key, weak] : downloads) {
    if (active >= 4) break;
    auto image = weak.lock();
    if (image->done || image->transfer) continue;
    auto request = imageRequestURL(image->request);
    if (!request) continue;
    image->transfer = std::make_shared<RemoteImage::Transfer>(request, requestFrame);
    ++active;
  }
}
