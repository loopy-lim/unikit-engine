#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#include "host.h"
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

sk_sp<SkImage> decodeImage(NSData *data, NSString *expected) {
  @autoreleasepool {
    if (!data.length || data.length > maxBytes) return nullptr;
    auto source = CGImageSourceCreateWithData((__bridge CFDataRef)data, nullptr);
    if (!source) return nullptr;
    NSString *type = (__bridge NSString *)CGImageSourceGetType(source);
    NSDictionary *props = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, nullptr));
    auto w = [props[(__bridge NSString *)kCGImagePropertyPixelWidth] unsignedLongValue];
    auto h = [props[(__bridge NSString *)kCGImagePropertyPixelHeight] unsignedLongValue];
    bool supported = expected ? [type isEqualToString:expected] :
        [@[@"public.png", @"public.jpeg", @"org.webmproject.webp", @"com.compuserve.gif"] containsObject:type];
    CGImageRef image = nullptr;
    if (supported && w && h && w <= 4096 && h <= 4096 && CGImageSourceGetCount(source) == 1 &&
        CGImageSourceGetStatus(source) == kCGImageStatusComplete)
      image = CGImageSourceCreateImageAtIndex(source, 0, nullptr);
    CFRelease(source);
    if (!image) return nullptr;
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

sk_sp<SkImage> Scene::decode(const std::string &uri) const {
  return decodeImage(readImage(assetRoot, uri), nil);
}

@interface ImageReceiver : NSObject <NSURLSessionDataDelegate> {
 @public
  std::atomic_bool finished;
  std::function<void()> wake;
  sk_sp<SkImage> pixels;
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
  if (!error && bytes) pixels = decodeImage(bytes, type);
  bytes = nil;
  finished.store(true);
  if (wake) wake();
}
@end

struct RemoteImage::Transfer {
  ImageReceiver *receiver = [ImageReceiver new];
  NSURLSession *session;
  Transfer(NSURL *url, const std::function<void()> &notify) {
    receiver->wake = notify;
    auto config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    config.HTTPCookieStorage = nil;
    config.URLCredentialStorage = nil;
    config.URLCache = nil;
    config.connectionProxyDictionary = @{};
    config.timeoutIntervalForResource = 15;
    session = [NSURLSession sessionWithConfiguration:config delegate:receiver delegateQueue:nil];
    [[session dataTaskWithURL:url] resume];
  }
  ~Transfer() { [session invalidateAndCancel]; }
};

std::shared_ptr<RemoteImage> Scene::request(const std::string &uri) {
  if (!remoteURL(uri)) return {};
  if (requestFrame) requestFrame();
  auto &slot = downloads[uri];
  if (auto existing = slot.lock(); existing && (!existing->done || existing->pixels)) return existing;
  auto image = std::make_shared<RemoteImage>();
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
    image->done = true;
    image->transfer.reset();
  }
  for (auto &[uri, weak] : downloads) {
    if (active >= 4) break;
    auto image = weak.lock();
    if (image->done || image->transfer) continue;
    image->transfer = std::make_shared<RemoteImage::Transfer>(remoteURL(uri), requestFrame);
    ++active;
  }
}
