import CoreGraphics
import Foundation
import UIKit

func fail(_ message: String) -> Never {
    fputs("FAIL: \(message)\n", stderr)
    fflush(stderr)
    exit(1)
}

func pump(_ seconds: TimeInterval) {
    RunLoop.main.run(until: Date(timeIntervalSinceNow: seconds))
}

func sampleRGBA(image: CGImage, x: Int, y: Int) -> (UInt8, UInt8, UInt8, UInt8) {
    let w = image.width
    let h = image.height
    guard x >= 0, x < w, y >= 0, y < h else {
        fail("Pixel coordinate (\(x), \(y)) out of bounds for \(w)x\(h)")
    }
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let cs = CGColorSpaceCreateDeviceRGB()
    let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
    guard let ctx = CGContext(
        data: &buf,
        width: w,
        height: h,
        bitsPerComponent: 8,
        bytesPerRow: w * 4,
        space: cs,
        bitmapInfo: info.rawValue
    ) else {
        fail("Failed to create RGBA CGContext")
    }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    let idx = (y * w + x) * 4
    return (buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3])
}

func countNonWhite(image: CGImage) -> Int {
    let w = image.width
    let h = image.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let cs = CGColorSpaceCreateDeviceRGB()
    let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
    guard let ctx = CGContext(
        data: &buf,
        width: w,
        height: h,
        bitsPerComponent: 8,
        bytesPerRow: w * 4,
        space: cs,
        bitmapInfo: info.rawValue
    ) else {
        fail("Failed to create RGBA CGContext")
    }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    var count = 0
    for i in stride(from: 0, to: buf.count, by: 4) {
        if buf[i] != 255 || buf[i + 1] != 255 || buf[i + 2] != 255 {
            count += 1
        }
    }
    return count
}

func savePNG(_ image: CGImage, to path: String) {
    let uiImage = UIImage(cgImage: image)
    guard let data = uiImage.pngData() else {
        fail("Failed to encode PNG for \(path)")
    }
    do {
        try data.write(to: URL(fileURLWithPath: path))
    } catch {
        fail("Failed to write PNG \(path): \(error)")
    }
}

func waitForFrame(_ latest: () -> CGImage?, predicate: (CGImage) -> Bool, timeout: TimeInterval = 3.0) -> CGImage {
    let deadline = Date(timeIntervalSinceNow: timeout)
    while Date() < deadline {
        if let img = latest(), predicate(img) {
            return img
        }
        pump(0.02)
    }
    fail("Timed out waiting for matching CGImage frame")
}

func runSyntheticTest(inputDir: String, outDir: String) {
    let view = UniKitRenderView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
    let bridge = HostBridge(bundleURL: URL(fileURLWithPath: inputDir))
    var latest: CGImage?
    var frameCount = 0
    bridge.onFrame = { image in
        frameCount += 1
        latest = image
        view.display(image)
    }

    bridge.startOrResize(width: 390, height: 844, scale: 3.0)
    let first = waitForFrame({ latest }, predicate: { $0.width == 390 && $0.height == 844 })
    let topBefore = sampleRGBA(image: first, x: 10, y: 10)
    let scrollBefore = sampleRGBA(image: first, x: 50, y: 300)
    guard topBefore.0 > 240 && topBefore.1 < 15 && topBefore.2 < 15 && topBefore.3 == 255 else {
        fail("Expected opaque RED at (10,10), got \(topBefore)")
    }
    guard scrollBefore.0 < 15 && scrollBefore.1 < 15 && scrollBefore.2 > 240 && scrollBefore.3 == 255 else {
        fail("Expected opaque BLUE at (50,300), got \(scrollBefore)")
    }
    // Verify magenta PNG asset rendered inside top box (around x=40, y=68)
    let swatch = sampleRGBA(image: first, x: 40, y: 68)
    guard swatch.0 > 240 && swatch.1 < 15 && swatch.2 > 240 && swatch.3 == 255 else {
        fail("Expected opaque MAGENTA asset swatch at (40,68), got \(swatch)")
    }
    savePNG(first, to: "\(outDir)/synthetic-initial.png")

    // Wait for timer replacement (40ms) + cancel check (10ms canceled)
    pump(0.25)

    // Native tap -> red turns green
    let beforeTapFrames = frameCount
    bridge.sendTap(x: 50, y: 50)
    let afterTap = waitForFrame({ latest }, predicate: { _ in frameCount > beforeTapFrames })
    let topAfter = sampleRGBA(image: afterTap, x: 10, y: 10)
    guard topAfter.0 < 15 && topAfter.1 > 240 && topAfter.2 < 15 && topAfter.3 == 255 else {
        fail("Expected opaque GREEN at (10,10) after tap, got \(topAfter)")
    }
    savePNG(afterTap, to: "\(outDir)/synthetic-after-tap.png")

    // Native drag positive toward end -> blue scrolls to yellow
    let beforeDragFrames = frameCount
    bridge.sendDrag(pointX: 50, pointY: 300, deltaX: 0, deltaY: 600)
    let afterDrag = waitForFrame({ latest }, predicate: { _ in frameCount > beforeDragFrames })
    let scrollAfter = sampleRGBA(image: afterDrag, x: 50, y: 300)
    guard scrollAfter.0 > 240 && scrollAfter.1 > 240 && scrollAfter.2 < 15 && scrollAfter.3 == 255 else {
        fail("Expected opaque YELLOW at (50,300) after scroll drag, got \(scrollAfter)")
    }
    savePNG(afterDrag, to: "\(outDir)/synthetic-after-drag.png")

    // Resize -> first Rust resize then {type:'size'} to JS
    bridge.startOrResize(width: 300, height: 600, scale: 2.0)
    let resized = waitForFrame({ latest }, predicate: { $0.width == 300 && $0.height == 600 })
    let resizedTop = sampleRGBA(image: resized, x: 10, y: 10)
    guard resizedTop.0 < 15 && resizedTop.1 > 240 && resizedTop.2 < 15 else {
        fail("Expected GREEN preserved after resize, got \(resizedTop)")
    }

    bridge.close()
    print("PASS: synthetic host test (RGB channels, loadOnce, monotonic now, wake replace/cancel, async post, tap, scroll drag, resize, close)")
}

func runRNFixtureTest(inputDir: String, outDir: String) {
    let view = UniKitRenderView(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let bridge = HostBridge(bundleURL: URL(fileURLWithPath: inputDir))
    var latest: CGImage?
    var frameCount = 0
    bridge.onFrame = { image in
        frameCount += 1
        latest = image
        view.display(image)
    }

    bridge.startOrResize(width: 393, height: 852, scale: 3.0)
    _ = waitForFrame({ latest }, predicate: { $0.width == 393 && $0.height == 852 })
    pump(0.3)
    guard let settled = latest else { fail("Missing settled RN frame") }
    let painted = countNonWhite(image: settled)
    guard painted > 500 else {
        fail("RN fixture painted too few non-white pixels: \(painted)")
    }
    savePNG(settled, to: "\(outDir)/rn-initial.png")
    print("RN initial: \(settled.width)x\(settled.height), nonWhite=\(painted), frames=\(frameCount)")

    // Verify button starts blue around (196, 150)
    let btnBefore = sampleRGBA(image: settled, x: 80, y: 150)
    guard btnBefore.2 > btnBefore.1 && btnBefore.2 > btnBefore.0 else {
        fail("Expected MobileCounter button to start blue at (80,150), got \(btnBefore)")
    }

    // Test tap on button -> turns green & updates count
    let framesBeforeInput = frameCount
    bridge.sendTap(x: 196, y: 150)
    let afterTap = waitForFrame({ latest }, predicate: { _ in frameCount > framesBeforeInput })
    pump(0.1)
    let settledTap = latest ?? afterTap
    let btnAfter = sampleRGBA(image: settledTap, x: 80, y: 150)
    guard btnAfter.1 > btnAfter.2 && btnAfter.1 > btnAfter.0 else {
        fail("Expected MobileCounter button to turn green after tap at (80,150), got \(btnAfter)")
    }
    savePNG(settledTap, to: "\(outDir)/rn-after-tap.png")

    // Test scroll drag positive toward end
    let framesBeforeDrag = frameCount
    bridge.sendDrag(pointX: 196, pointY: 500, deltaX: 0, deltaY: 220)
    let afterDrag = waitForFrame({ latest }, predicate: { _ in frameCount > framesBeforeDrag })
    pump(0.1)
    let settledDrag = latest ?? afterDrag
    savePNG(settledDrag, to: "\(outDir)/rn-after-drag.png")
    print("RN after input: frames=\(frameCount) (before=\(framesBeforeInput)), btnBefore=\(btnBefore), btnAfter=\(btnAfter)")

    // Test resize
    bridge.startOrResize(width: 420, height: 700, scale: 2.0)
    let resized = waitForFrame({ latest }, predicate: { $0.width == 420 && $0.height == 700 })
    let resizedPainted = countNonWhite(image: resized)
    guard resizedPainted > 500 else {
        fail("RN fixture after resize painted too few non-white pixels: \(resizedPainted)")
    }
    savePNG(resized, to: "\(outDir)/rn-resized.png")
    print("RN resized: \(resized.width)x\(resized.height), nonWhite=\(resizedPainted)")

    bridge.close()
    print("PASS: RN MobileCounter fixture test")
}

let args = CommandLine.arguments
guard args.count >= 3 else {
    fail("usage: verify SYNTHETIC_DIR OUT_DIR [RN_FIXTURE_DIR]")
}
runSyntheticTest(inputDir: args[1], outDir: args[2])
if args.count >= 4 {
    runRNFixtureTest(inputDir: args[3], outDir: args[2])
}
