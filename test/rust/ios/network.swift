import Foundation

@main
struct NetworkCheck {
    static func main() {
        let bundle = URL(fileURLWithPath: CommandLine.arguments[1])
        let stop = bundle.deletingLastPathComponent().appendingPathComponent("close")
        let bridge = HostBridge(bundleURL: bundle)
        bridge.startOrResize(width: 390, height: 844, scale: 3)
        let deadline = Date(timeIntervalSinceNow: 25)
        while Date() < deadline {
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01))
            if FileManager.default.fileExists(atPath: stop.path) {
                bridge.close()
                return
            }
        }
        bridge.close()
        exit(1)
    }
}
