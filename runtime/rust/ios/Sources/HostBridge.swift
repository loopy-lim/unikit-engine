import CoreGraphics
import Foundation
import JavaScriptCore
import OSLog
import UIKit

final class HostBridge {
    private let logger: OSLog
    private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    private let bundleURL: URL

    private var mobile: OpaquePointer?
    private var context: JSContext?
    private var logicalWidth: UInt32 = 0
    private var logicalHeight: UInt32 = 0
    private var currentScale: Double = 1.0

    private var dark = false
    private var started = false
    private var closed = false
    private var appLoaded = false

    private var postQueue: [String] = []
    private var drainScheduled = false
    private var wakeWorkItem: DispatchWorkItem?
    private var clayTimer: DispatchSourceTimer?

    var onFrame: ((CGImage) -> Void)?
    var onKeyboard: ((Int?, Bool) -> Void)?

    func edit(tag: Int, operation: String, value: String) {
        guard !closed, started, value.utf8.count <= 1_048_576 else { return }
        enqueueJSONObject(["type": "editor", "tag": tag, "op": operation, "value": value])
    }

    init(bundleURL: URL = Bundle.main.bundleURL) {
        self.bundleURL = bundleURL
        let subsystem = Bundle.main.bundleIdentifier ?? "dev.unikit.ios"
        self.logger = OSLog(subsystem: subsystem, category: "host")
    }

    deinit {
        close()
    }

    func log(_ message: String) {
        let line = "[unikit] \(message)"
        os_log("%{public}@", log: logger, type: .default, line)
        fputs(line + "\n", stderr)
        fflush(stderr)
    }

    func startOrResize(width: UInt32, height: UInt32, scale: Double) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard !closed, width > 0, height > 0 else { return }
        let safeScale = scale.isFinite && scale > 0 ? scale : 1.0

        if !started {
            started = true
            logicalWidth = width
            logicalHeight = height
            currentScale = safeScale
            initializeRuntime(width: width, height: height, scale: safeScale)
            return
        }

        if logicalWidth == width && logicalHeight == height && currentScale == safeScale {
            return
        }

        logicalWidth = width
        logicalHeight = height
        currentScale = safeScale

        if let mobile {
            unikit_mobile_resize(mobile, width, height)
        }
        sendJSONToJS([
            "type": "size",
            "width": Int(width),
            "height": Int(height),
            "scale": safeScale,
        ])
    }

    func sendTap(x: Double, y: Double) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard started, !closed, x.isFinite, y.isFinite else { return }
        enqueueJSONObject([
            "type": "click",
            "x": x,
            "y": y,
        ])
    }

    func sendDrag(pointX: Double, pointY: Double, deltaX: Double, deltaY: Double) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard started, !closed,
              pointX.isFinite, pointY.isFinite,
              deltaX.isFinite, deltaY.isFinite,
              (deltaX != 0.0 || deltaY != 0.0) else { return }
        enqueueJSONObject([
            "type": "wheel",
            "point": [pointX, pointY],
            "delta": [deltaX, deltaY],
        ])
    }

    func setAppearance(dark: Bool) {
        guard !closed, self.dark != dark else { return }
        self.dark = dark
        if started { sendJSONToJS(["type": "appearance", "dark": dark]) }
    }

    func sendFocus(active: Bool) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard started, !closed else { return }
        sendJSONToJS([
            "type": "focus",
            "active": active,
        ])
    }

    func close() {
        dispatchPrecondition(condition: .onQueue(.main))
        guard !closed else { return }
        closed = true

        wakeWorkItem?.cancel()
        wakeWorkItem = nil
        clayTimer?.cancel()
        clayTimer = nil
        postQueue.removeAll()
        drainScheduled = false

        if started, let context {
            callJSFunction(named: "__unikitClose", in: context, arguments: [])
        }
        context = nil

        if let mobile {
            unikit_mobile_free(mobile)
            self.mobile = nil
        }
    }

    private func initializeRuntime(width: UInt32, height: UInt32, scale: Double) {
        let assetsURL = bundleURL.appendingPathComponent("assets", isDirectory: true)
        var isDir: ObjCBool = false
        let hasAssets = FileManager.default.fileExists(atPath: assetsURL.path, isDirectory: &isDir) && isDir.boolValue
        let assetsPath: String? = hasAssets ? assetsURL.path : nil

        let created = unikit_mobile_new(width, height, assetsPath, bundleURL.path)

        guard let created else {
            log("Failed to initialize Rust Mobile runtime")
            return
        }
        self.mobile = created

        guard let jsContext = JSContext() else {
            log("Failed to create JSContext")
            return
        }
        self.context = jsContext
        if FileManager.default.fileExists(atPath: bundleURL.appendingPathComponent("Frameworks/libLynxClayWindowless.dylib").path) {
            let timer = DispatchSource.makeTimerSource(queue: .main)
            timer.schedule(deadline: .now(), repeating: .milliseconds(16))
            timer.setEventHandler { [weak self] in self?.handleRustMessage(#"{"type":"tick"}"#) }
            clayTimer = timer
            timer.resume()
        }

        jsContext.exceptionHandler = { [weak self] _, exception in
            guard let self else { return }
            let message = exception?.toString() ?? "Unknown JS exception"
            let stack = exception?.objectForKeyedSubscript("stack")?.toString() ?? ""
            if !stack.isEmpty && stack != "undefined" {
                self.log("JS Exception: \(message)\n\(stack)")
            } else {
                self.log("JS Exception: \(message)")
            }
        }

        installGlobals(in: jsContext)

        let bridgeURL = bundleURL.appendingPathComponent("bridge.js")
        guard let bridgeSource = try? String(contentsOf: bridgeURL, encoding: .utf8) else {
            log("Missing bridge.js at \(bridgeURL.path)")
            return
        }
        jsContext.evaluateScript(bridgeSource, withSourceURL: URL(string: "file:///bridge.js"))

        callJSFunction(
            named: "__unikitStart",
            in: jsContext,
            arguments: [Double(width), Double(height), scale]
        )
    }

    private func installGlobals(in jsContext: JSContext) {
        jsContext.setObject(dark, forKeyedSubscript: "__unikitDark" as NSString)
        let postBlock: @convention(block) (JSValue) -> Void = { [weak self] value in
            guard let self, !self.closed else { return }
            guard !value.isUndefined, !value.isNull, let json = value.toString() else { return }
            self.enqueuePost(json)
        }
        jsContext.setObject(postBlock, forKeyedSubscript: "__unikitPost" as NSString)

        let nowBlock: @convention(block) () -> Double = {
            Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000.0
        }
        jsContext.setObject(nowBlock, forKeyedSubscript: "__unikitNow" as NSString)

        let uuid: @convention(block) () -> String = { UUID().uuidString.lowercased() }
        jsContext.setObject(uuid, forKeyedSubscript: "__unikitUUID" as NSString)
        let encode: @convention(block) (String) -> String = { Data($0.utf8).base64EncodedString() }
        let decode: @convention(block) (String) -> String = { text in
            guard let bytes = Data(base64Encoded: text) else { return "" }
            return String(decoding: bytes, as: UTF8.self)
        }
        let byteLength: @convention(block) (String) -> Int = { $0.utf8.count }
        jsContext.setObject(encode, forKeyedSubscript: "__unikitEncode" as NSString)
        jsContext.setObject(decode, forKeyedSubscript: "__unikitDecode" as NSString)
        jsContext.setObject(byteLength, forKeyedSubscript: "__unikitByteLength" as NSString)

        let wakeBlock: @convention(block) (Double) -> Void = { [weak self] delayMs in
            self?.scheduleWake(delayMs: delayMs)
        }
        jsContext.setObject(wakeBlock, forKeyedSubscript: "__unikitWake" as NSString)

        let logBlock: @convention(block) (JSValue) -> Void = { [weak self] value in
            guard let self else { return }
            let text = value.isUndefined ? "undefined" : (value.isNull ? "null" : (value.toString() ?? ""))
            self.log(text)
        }
        jsContext.setObject(logBlock, forKeyedSubscript: "__unikitLog" as NSString)

        let loadAppBlock: @convention(block) () -> Void = { [weak self] in
            self?.loadAppOnce()
        }
        jsContext.setObject(loadAppBlock, forKeyedSubscript: "__unikitLoadApp" as NSString)

        jsContext.setObject(
            UIDevice.current.systemVersion as NSString,
            forKeyedSubscript: "__unikitSystemVersion" as NSString
        )

        jsContext.evaluateScript("""
            (function() {
              if (typeof globalThis.performance === 'undefined') {
                globalThis.performance = { now: function() { return globalThis.__unikitNow(); } };
              }
              const _log = function() {
                const parts = [];
                for (let i = 0; i < arguments.length; i++) parts.push(String(arguments[i]));
                globalThis.__unikitLog(parts.join(' '));
              };
              globalThis.console = { log: _log, info: _log, warn: _log, error: _log, debug: _log, trace: _log };
            })();
            """)
    }

    private func loadAppOnce() {
        guard !closed, !appLoaded, let jsContext = context else { return }
        appLoaded = true
        let appURL = bundleURL.appendingPathComponent("app.bundle.js")
        guard let source = try? String(contentsOf: appURL, encoding: .utf8) else {
            let msg = "Missing app.bundle.js at \(appURL.path)"
            log(msg)
            jsContext.exception = JSValue(newErrorFromMessage: msg, in: jsContext)
            return
        }
        jsContext.evaluateScript(source, withSourceURL: URL(string: "file:///app.bundle.js"))
    }

    private func scheduleWake(delayMs: Double) {
        wakeWorkItem?.cancel()
        wakeWorkItem = nil

        guard !closed, delayMs.isFinite, delayMs >= 0 else { return }
        let clampedMs = min(delayMs, 2_147_483_647.0)

        var workItem: DispatchWorkItem!
        workItem = DispatchWorkItem { [weak self] in
            guard let self, !self.closed else { return }
            guard let current = self.wakeWorkItem, current === workItem, !workItem.isCancelled else { return }
            self.wakeWorkItem = nil
            guard let jsContext = self.context else { return }
            self.callJSFunction(named: "__unikitTick", in: jsContext, arguments: [])
        }
        wakeWorkItem = workItem

        if clampedMs == 0 {
            DispatchQueue.main.async(execute: workItem)
        } else {
            let deadline = DispatchTime.now() + (clampedMs / 1000.0)
            DispatchQueue.main.asyncAfter(deadline: deadline, execute: workItem)
        }
    }

    private func enqueueJSONObject(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let json = String(data: data, encoding: .utf8) else {
            return
        }
        enqueuePost(json)
    }

    private func enqueuePost(_ json: String) {
        postQueue.append(json)
        scheduleDrain()
    }

    private func scheduleDrain() {
        guard !drainScheduled, !closed else { return }
        drainScheduled = true
        DispatchQueue.main.async { [weak self] in
            self?.drainNext()
        }
    }

    private func drainNext() {
        drainScheduled = false
        guard !closed, !postQueue.isEmpty else { return }
        let json = postQueue.removeFirst()
        handleRustMessage(json)
        if !postQueue.isEmpty && !closed {
            scheduleDrain()
        }
    }

    private func handleRustMessage(_ json: String) {
        guard let mobile, !closed else { return }

        var outEvent: UnsafeMutablePointer<CChar>? = nil
        var outError: UnsafeMutablePointer<CChar>? = nil
        let ok = json.withCString { cJson in
            unikit_mobile_handle(mobile, cJson, &outEvent, &outError)
        }
        defer {
            if let outEvent { unikit_string_free(outEvent) }
            if let outError { unikit_string_free(outError) }
        }

        if !ok {
            let errText = outError.map { String(cString: $0) } ?? "Unknown Rust error"
            log("Rust error: \(errText)")
            return
        }

        guard let outEvent else { return }
        let response = String(cString: outEvent)
        guard !response.isEmpty else { return }
        if let object = try? JSONSerialization.jsonObject(with: Data(response.utf8)) as? [String: Any] {
            if object["paint"] as? Bool == true || ["layout", "scroll", "input", "click"].contains(object["type"] as? String ?? "") {
                refreshFrame()
            }
            if object["keyboard"] != nil {
                let tag = object["keyboard"] as? Int ?? 0
                onKeyboard?(tag > 0 ? tag : nil, object["secure"] as? Bool ?? false)
            }
        }
        sendRawJSONToJS(response)
    }

    private func refreshFrame() {
        guard let mobile, logicalWidth > 0, logicalHeight > 0 else { return }
        let buf = unikit_mobile_pixels(mobile)
        let expectedCount = Int(logicalWidth) * Int(logicalHeight)
        guard let ptr = buf.ptr, buf.len == expectedCount else { return }

        let byteCount = expectedCount * MemoryLayout<UInt32>.stride
        let data = Data(bytes: ptr, count: byteCount)
        guard let provider = CGDataProvider(data: data as CFData) else { return }
        let bitmapInfo = CGBitmapInfo(
            rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        )
        guard let image = CGImage(
            width: Int(logicalWidth),
            height: Int(logicalHeight),
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: Int(logicalWidth) * 4,
            space: colorSpace,
            bitmapInfo: bitmapInfo,
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        ) else { return }
        onFrame?(image)
    }

    private func sendJSONToJS(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let json = String(data: data, encoding: .utf8) else {
            return
        }
        sendRawJSONToJS(json)
    }

    private func sendRawJSONToJS(_ json: String) {
        guard !closed, let jsContext = context else { return }
        callJSFunction(named: "__unikitReceive", in: jsContext, arguments: [json])
    }

    private func callJSFunction(named name: String, in jsContext: JSContext, arguments: [Any]) {
        guard let fn = jsContext.objectForKeyedSubscript(name), !fn.isUndefined, !fn.isNull else {
            return
        }
        _ = fn.call(withArguments: arguments)
    }
}
