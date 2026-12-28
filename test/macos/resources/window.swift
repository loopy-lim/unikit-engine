import AppKit

let pid = pid_t(CommandLine.arguments[1])!
let deadline = Date().addingTimeInterval(8)
repeat {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String: Any]] ?? []
    for window in windows where window[kCGWindowOwnerPID as String] as? pid_t == pid && window[kCGWindowLayer as String] as? Int == 0 {
        guard let bounds = window[kCGWindowBounds as String] as? [String: Double],
              let width = bounds["Width"], let height = bounds["Height"], width >= 360, height >= 340,
              let id = window[kCGWindowNumber as String] as? UInt32 else { continue }
        print(id, Int(width), Int(height))
        exit(0)
    }
    Thread.sleep(forTimeInterval: 0.025)
} while Date() < deadline
exit(1)
