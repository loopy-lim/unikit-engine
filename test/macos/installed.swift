import AppKit

let executable = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath()
let pid = CommandLine.arguments.count > 2 ? pid_t(CommandLine.arguments[2])! : nil
let deadline = Date().addingTimeInterval(15)
var target: NSRunningApplication?
var visibleSince: Date?
while Date() < deadline {
    RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    if target == nil {
        target = NSWorkspace.shared.runningApplications.first {
            (pid == nil || $0.processIdentifier == pid) && $0.executableURL?.resolvingSymlinksInPath().path == executable.path
        }
    }
    guard let app = target else { continue }
    if app.isTerminated { break }
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let visible = windows.contains { window in
        guard window[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier,
              window[kCGWindowLayer as String] as? Int == 0,
              let bounds = window[kCGWindowBounds as String] as? [String: Double] else { return false }
        return bounds["Width", default: 0] > 100 && bounds["Height", default: 0] > 100
    }
    if !visible { visibleSince = nil; continue }
    if visibleSince == nil { visibleSince = Date() }
    if Date().timeIntervalSince(visibleSince!) < 1 { continue }
    guard app.terminate() else { break }
    print("VISIBLE_WINDOW pid=\(app.processIdentifier) \(executable.path)")
    exit(0)
}
target?.forceTerminate()
fputs("No persistent application window at requested executable path\n", stderr)
exit(1)
