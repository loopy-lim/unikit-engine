import Foundation
import CoreGraphics

@main
struct CounterCheck {
    static func main() {
        let bundle = URL(fileURLWithPath: CommandLine.arguments[1])
        let storage = bundle.deletingLastPathComponent().appendingPathComponent("counter-check-\(UUID().uuidString)")
        try! FileManager.default.createDirectory(at: storage.appendingPathComponent("Library"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: storage) }
        setenv("HOME", storage.path, 1)
        for pass in 0...1 {
            let bridge = HostBridge(bundleURL: bundle)
            var frame: CGImage?
            bridge.onFrame = { frame = $0 }
            var editor: Int?
            bridge.onKeyboard = { tag, secure in
                precondition(!secure)
                editor = tag
            }
            func waitFor(_ description: String, _ ready: (CGImage) -> Bool) {
                let deadline = Date(timeIntervalSinceNow: 10)
                while Date() < deadline {
                    if let image = frame, ready(image) { return }
                    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01))
                }
                fatalError("Missing counter frame: \(description)")
            }
            func color(_ image: CGImage, _ y: Int = 180) -> UInt32 {
                let data = image.dataProvider!.data!
                let offset = image.bytesPerRow * y + 200 * 4
                let bytes = CFDataGetBytePtr(data)!
                return UInt32(bytes[offset + 2]) << 16 | UInt32(bytes[offset + 1]) << 8 | UInt32(bytes[offset])
            }
            bridge.setAppearance(dark: true)
            bridge.startOrResize(width: 390, height: 844, scale: 3)
            waitFor("initial dark appearance") { color($0, 60) == 0x141d2c }
            bridge.setAppearance(dark: false)
            waitFor("appearance change") { color($0, 60) == 0xf4f7fc }
            if pass == 0 {
                waitFor("initial") { color($0) == 0x2350ba }
                RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.2))
                bridge.sendTap(x: 150, y: 180)
            }
            waitFor("stored count") { color($0) == 0x167353 }
            bridge.sendTap(x: 120, y: 295)
            waitFor("focus") { _ in editor != nil }
            bridge.edit(tag: editor!, operation: "compose", value: "하")
            bridge.edit(tag: editor!, operation: "commit", value: "한글🚆")
            waitFor("controlled text") { color($0, 295) == 0xfac856 }
            bridge.edit(tag: editor!, operation: "key", value: "Backspace")
            waitFor("delete") { color($0, 295) == 0xffffff }
            bridge.edit(tag: editor!, operation: "key", value: "Enter")
            waitFor("blur") { _ in editor == nil }
            waitFor("first row") { color($0, 370) == 0xdce7fa }
            bridge.sendTap(x: 110, y: 370)
            waitFor("animated intermediate row") { color($0, 370) == 0xf4f7fc && color($0, 800) == 0xf4f7fc }
            waitFor("last row") { color($0, 800) == 0xb8e5d5 }
            bridge.sendDrag(pointX: 80, pointY: 420, deltaX: 0, deltaY: -90)
            waitFor("scroll") { color($0, 800) == 0xf4f7fc && color($0) == 0x167353 }
            bridge.startOrResize(width: 844, height: 390, scale: 3)
            waitFor("resize") { $0.width == 844 && $0.height == 390 && color($0) == 0x167353 }
            bridge.close()
        }
        print("iOS JSC + RN + Rust: appearance, tap, composition, controlled input, delete, blur, animated scrollToEnd, drag, resize, storage remount passed")
    }
}
