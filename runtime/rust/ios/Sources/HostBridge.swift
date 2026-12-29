import AudioToolbox
import CoreGraphics
import Foundation
import JavaScriptCore
import OSLog
import Security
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
    private var safeArea = UIEdgeInsets.zero
    private var insetValues: [String: Double] {
        ["top": Double(safeArea.top), "right": Double(safeArea.right),
         "bottom": Double(safeArea.bottom), "left": Double(safeArea.left)]
    }

    private var accessibilityObservers: [NSObjectProtocol] = []
    private var accessibilityStates: [Notification.Name: Bool] = [:]
    private var presentedSheets: [UIViewController] = []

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

    func startOrResize(width: UInt32, height: UInt32, scale: Double, insets: UIEdgeInsets = .zero) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard !closed, width > 0, height > 0 else { return }
        let safeScale = scale.isFinite && scale > 0 ? scale : 1.0
        let insetsChanged = safeArea != insets
        safeArea = insets

        if !started {
            started = true
            logicalWidth = width
            logicalHeight = height
            currentScale = safeScale
            initializeRuntime(width: width, height: height, scale: safeScale)
            return
        }

        let resized = logicalWidth != width || logicalHeight != height || currentScale != safeScale
        if !resized && !insetsChanged {
            return
        }

        logicalWidth = width
        logicalHeight = height
        currentScale = safeScale

        if resized, let mobile {
            unikit_mobile_resize(mobile, width, height)
        }
        sendJSONToJS([
            "type": "size",
            "width": Int(width),
            "height": Int(height),
            "scale": safeScale,
            "insets": insetValues,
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

        for observer in accessibilityObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        accessibilityObservers.removeAll()
        for sheet in presentedSheets {
            sheet.dismiss(animated: false)
        }
        presentedSheets.removeAll()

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
            arguments: [Double(width), Double(height), scale, insetValues]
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

        let random: @convention(block) (Int) -> String? = { size in
            guard (0...65536).contains(size) else { return nil }
            if size == 0 { return "" }
            var bytes = [UInt8](repeating: 0, count: size)
            guard SecRandomCopyBytes(kSecRandomDefault, size, &bytes) == errSecSuccess else { return nil }
            return Data(bytes).base64EncodedString()
        }
        jsContext.setObject(random, forKeyedSubscript: "__unikitRandomBase64" as NSString)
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

        installModules(in: jsContext)
    }

    private static let modulesScript = """
        (function (g) {
          const names = ['__unikitA11yQuery', '__unikitA11yAnnounce', '__unikitVibrate', '__unikitClipboardRead',
            '__unikitClipboardWrite', '__unikitSheet', '__unikitShare', '__unikitDismissSheet'];
          const native = {};
          for (const name of names) {
            if (typeof g[name] !== 'function') throw new Error('Missing native service ' + name);
            native[name] = g[name];
            delete g[name];
          }
          const callback = (value, label) => {
            if (typeof value !== 'function') throw new TypeError(label + ' must be a function');
            return value;
          };
          const string = (value, label) => {
            if (typeof value !== 'string') throw new TypeError(label + ' must be a string');
            return value;
          };
          const object = (value, label) => {
            if (value === null || typeof value !== 'object') throw new TypeError(label + ' must be an object');
            return value;
          };
          const strings = (value, label) => {
            if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
              throw new TypeError(label + ' must be an array of strings');
            }
            return value;
          };
          const state = key => (onSuccess, onError) => {
            callback(onSuccess, 'onSuccess');
            callback(onError, 'onError');
            onSuccess(native.__unikitA11yQuery(key));
          };
          g.__unikitModules = {
            AccessibilityManager: {
              getCurrentBoldTextState: state('boldText'),
              getCurrentGrayscaleState: state('grayscale'),
              getCurrentInvertColorsState: state('invertColors'),
              getCurrentReduceMotionState: state('reduceMotion'),
              getCurrentReduceTransparencyState: state('reduceTransparency'),
              getCurrentVoiceOverState: state('voiceOver'),
              getCurrentDarkerSystemColorsState: state('darkerSystemColors'),
              getCurrentPrefersCrossFadeTransitionsState: state('prefersCrossFadeTransitions'),
              getCurrentShowBordersState: state('showBorders'),
              announceForAccessibility(announcement) {
                native.__unikitA11yAnnounce(string(announcement, 'announcement'), false, null);
              },
              announceForAccessibilityWithOptions(announcement, options) {
                const value = object(options, 'options');
                if (value.queue !== undefined && typeof value.queue !== 'boolean') {
                  throw new TypeError('options.queue must be a boolean');
                }
                const priority = value.priority;
                if (priority !== undefined && priority !== 'low' && priority !== 'default' && priority !== 'high') {
                  throw new TypeError('options.priority must be low, default or high');
                }
                native.__unikitA11yAnnounce(string(announcement, 'announcement'), value.queue === true, priority ?? null);
              },
            },
            Vibration: {
              getConstants: () => ({}),
              vibrate(pattern) {
                if (typeof pattern !== 'number' || !Number.isFinite(pattern)) {
                  throw new TypeError('Vibration.vibrate expects a duration');
                }
                native.__unikitVibrate(pattern);
              },
              vibrateByPattern() { console.warn('Vibration.vibrateByPattern does not have an iOS implementation'); },
              cancel() { console.warn('Vibration.cancel does not have an iOS implementation'); },
            },
            Clipboard: {
              getConstants: () => ({}),
              async getString() {
                const content = native.__unikitClipboardRead();
                if (content === null) throw new Error('Invalid clipboard data');
                return content;
              },
              setString(content) {
                if (!native.__unikitClipboardWrite(string(content, 'content'))) throw new Error('Invalid clipboard text');
              },
            },
            ActionSheetManager: {
              getConstants: () => ({}),
              showActionSheetWithOptions(options, onSelect) {
                const value = object(options, 'options');
                callback(onSelect, 'callback');
                native.__unikitSheet({
                  title: value.title ?? null,
                  message: value.message ?? null,
                  options: strings(value.options, 'options.options'),
                  cancelButtonIndex: value.cancelButtonIndex ?? -1,
                  destructiveButtonIndices: value.destructiveButtonIndices ?? [],
                  disabledButtonIndices: value.disabledButtonIndices ?? [],
                }, onSelect);
              },
              showShareActionSheetWithOptions(options, onFailure, onComplete) {
                const value = object(options, 'options');
                callback(onFailure, 'failureCallback');
                callback(onComplete, 'successCallback');
                for (const key of ['message', 'url', 'subject']) {
                  if (value[key] !== undefined && value[key] !== null && typeof value[key] !== 'string') {
                    throw new TypeError('options.' + key + ' must be a string');
                  }
                }
                const excluded = value.excludedActivityTypes;
                native.__unikitShare({
                  message: value.message ?? null,
                  url: value.url ?? null,
                  subject: value.subject ?? null,
                  excludedActivityTypes: excluded === undefined || excluded === null
                    ? [] : strings(excluded, 'options.excludedActivityTypes'),
                }, onFailure, onComplete);
              },
              dismissActionSheet() { native.__unikitDismissSheet(); },
            },
          };
        })(globalThis);
        """

    private func installModules(in jsContext: JSContext) {
        let query: @convention(block) (String) -> Bool = { name in
            switch name {
            case "boldText": return UIAccessibility.isBoldTextEnabled
            case "grayscale": return UIAccessibility.isGrayscaleEnabled
            case "invertColors": return UIAccessibility.isInvertColorsEnabled
            case "reduceMotion": return UIAccessibility.isReduceMotionEnabled
            case "darkerSystemColors": return UIAccessibility.isDarkerSystemColorsEnabled
            case "prefersCrossFadeTransitions": return UIAccessibility.prefersCrossFadeTransitions
            case "reduceTransparency": return UIAccessibility.isReduceTransparencyEnabled
            case "showBorders": return UIAccessibility.buttonShapesEnabled
            case "voiceOver": return UIAccessibility.isVoiceOverRunning
            default: return false
            }
        }
        let announce: @convention(block) (String, Bool, String?) -> Void = { message, queue, priority in
            unikit_announce(message, queue, priority)
        }
        let vibrate: @convention(block) (Double) -> Void = { _ in
            AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
        }
        let read: @convention(block) () -> String? = {
            guard let text = UIPasteboard.general.string else { return "" }
            return text.utf8.count <= 1_048_576 ? text : nil
        }
        let write: @convention(block) (String) -> Bool = { text in
            guard text.utf8.count <= 1_048_576 else { return false }
            UIPasteboard.general.string = text
            return true
        }
        let sheet: @convention(block) (JSValue, JSValue) -> Void = { [weak self] options, callback in
            self?.showActionSheet(options, callback: callback)
        }
        let share: @convention(block) (JSValue, JSValue, JSValue) -> Void = { [weak self] options, failure, success in
            self?.showShareSheet(options, failure: failure, success: success)
        }
        let dismiss: @convention(block) () -> Void = { [weak self] in self?.dismissActionSheet() }
        jsContext.setObject(query, forKeyedSubscript: "__unikitA11yQuery" as NSString)
        jsContext.setObject(announce, forKeyedSubscript: "__unikitA11yAnnounce" as NSString)
        jsContext.setObject(vibrate, forKeyedSubscript: "__unikitVibrate" as NSString)
        jsContext.setObject(read, forKeyedSubscript: "__unikitClipboardRead" as NSString)
        jsContext.setObject(write, forKeyedSubscript: "__unikitClipboardWrite" as NSString)
        jsContext.setObject(sheet, forKeyedSubscript: "__unikitSheet" as NSString)
        jsContext.setObject(share, forKeyedSubscript: "__unikitShare" as NSString)
        jsContext.setObject(dismiss, forKeyedSubscript: "__unikitDismissSheet" as NSString)
        jsContext.evaluateScript(Self.modulesScript, withSourceURL: URL(string: "file:///unikit-modules.js"))
        observeAccessibility()
    }

    private func observeAccessibility() {
        let traits: [(name: Notification.Name, event: String, read: () -> Bool)] = [
            (UIAccessibility.reduceMotionStatusDidChangeNotification, "reduceMotionChanged", { UIAccessibility.isReduceMotionEnabled }),
            (UIAccessibility.voiceOverStatusDidChangeNotification, "screenReaderChanged", { UIAccessibility.isVoiceOverRunning }),
            (UIAccessibility.boldTextStatusDidChangeNotification, "boldTextChanged", { UIAccessibility.isBoldTextEnabled }),
            (UIAccessibility.grayscaleStatusDidChangeNotification, "grayscaleChanged", { UIAccessibility.isGrayscaleEnabled }),
            (UIAccessibility.invertColorsStatusDidChangeNotification, "invertColorsChanged", { UIAccessibility.isInvertColorsEnabled }),
            (UIAccessibility.darkerSystemColorsStatusDidChangeNotification, "darkerSystemColorsChanged", { UIAccessibility.isDarkerSystemColorsEnabled }),
            (UIAccessibility.reduceTransparencyStatusDidChangeNotification, "reduceTransparencyChanged", { UIAccessibility.isReduceTransparencyEnabled }),
            (UIAccessibility.buttonShapesEnabledStatusDidChangeNotification, "showBordersChanged", { UIAccessibility.buttonShapesEnabled }),
        ]
        for trait in traits {
            accessibilityStates[trait.name] = trait.read()
            let observer = NotificationCenter.default.addObserver(forName: trait.name, object: nil, queue: .main) { [weak self] _ in
                guard let self, !self.closed else { return }
                let value = trait.read()
                if self.accessibilityStates[trait.name] != value {
                    self.accessibilityStates[trait.name] = value
                    self.emitDeviceEvent(trait.event, argument: value)
                }
            }
            accessibilityObservers.append(observer)
        }
        let finished = NotificationCenter.default.addObserver(
            forName: UIAccessibility.announcementDidFinishNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            let info = note.userInfo ?? [:]
            let text = info[UIAccessibility.announcementStringValueUserInfoKey] as? String ?? ""
            let success = (info[UIAccessibility.announcementWasSuccessfulUserInfoKey] as? NSNumber)?.boolValue ?? false
            self?.emitDeviceEvent("announcementFinished", argument: ["announcement": text, "success": success] as [String: Any])
        }
        accessibilityObservers.append(finished)
    }

    private func emitDeviceEvent(_ name: String, argument: Any) {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in self?.emitDeviceEvent(name, argument: argument) }
            return
        }
        guard !closed, let jsContext = context,
              let emitter = jsContext.objectForKeyedSubscript("__rctDeviceEventEmitter"), emitter.isObject,
              let emit = emitter.objectForKeyedSubscript("emit"), emit.isObject else { return }
        _ = emitter.invokeMethod("emit", withArguments: [name, argument])
    }

    private func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }

    private func jsString(_ value: JSValue) -> String? {
        guard !value.isUndefined, !value.isNull else { return nil }
        return value.toString()
    }

    private func jsInts(_ value: JSValue) -> [Int] {
        guard value.isArray else { return [] }
        return value.toArray().compactMap { ($0 as? NSNumber)?.intValue }
    }

    private func showActionSheet(_ options: JSValue, callback: JSValue) {
        let title = jsString(options.objectForKeyedSubscript("title")) ?? ""
        let message = jsString(options.objectForKeyedSubscript("message"))
        let labels = (options.objectForKeyedSubscript("options").toArray() as? [String]) ?? []
        let cancel = Int(options.objectForKeyedSubscript("cancelButtonIndex")?.toInt32() ?? -1)
        let destructive = jsInts(options.objectForKeyedSubscript("destructiveButtonIndices"))
        let disabled = jsInts(options.objectForKeyedSubscript("disabledButtonIndices"))
        onMain { [weak self] in
            guard let self, !self.closed else { return }
            guard let presenter = self.presentedViewController() else {
                self.log("No window to present an action sheet")
                return
            }
            let sheet = UIAlertController(title: title, message: message, preferredStyle: .actionSheet)
            var completed = false
            for (index, label) in labels.enumerated() {
                let style: UIAlertAction.Style = destructive.contains(index)
                    ? .destructive
                    : (index == cancel ? UIAlertAction.Style.cancel : .default)
                sheet.addAction(UIAlertAction(title: label, style: style) { [weak self, weak sheet] _ in
                    guard let self, !self.closed, !completed else { return }
                    completed = true
                    self.forgetSheet(sheet)
                    callback.call(withArguments: [index])
                })
            }
            for index in disabled where index >= 0 && index < sheet.actions.count {
                sheet.actions[index].isEnabled = false
            }
            self.presentedSheets.append(sheet)
            self.presentSheet(sheet, from: presenter)
        }
    }

    private func showShareSheet(_ options: JSValue, failure: JSValue, success: JSValue) {
        let message = jsString(options.objectForKeyedSubscript("message"))
        let url = jsString(options.objectForKeyedSubscript("url"))
        let subject = jsString(options.objectForKeyedSubscript("subject"))
        let excluded = (options.objectForKeyedSubscript("excludedActivityTypes").toArray() as? [String]) ?? []
        let text = [message, url].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")
        onMain { [weak self] in
            guard let self, !self.closed else { return }
            guard !text.isEmpty, text.utf8.count <= 1_048_576 else {
                failure.call(withArguments: [["message": "No url or message to share"]])
                return
            }
            guard let presenter = self.presentedViewController() else {
                failure.call(withArguments: [["message": "No window to present the share sheet"]])
                return
            }
            let controller = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            controller.excludedActivityTypes = excluded.map { UIActivity.ActivityType($0) }
            if let subject, controller.responds(to: Selector(("setSubject:"))) {
                controller.setValue(subject, forKey: "subject")
            }
            controller.completionWithItemsHandler = { [weak self, weak controller] activityType, completed, _, error in
                guard let self, !self.closed else { return }
                self.forgetSheet(controller)
                if let error {
                    failure.call(withArguments: [["message": error.localizedDescription]])
                } else if let activityType {
                    success.call(withArguments: [completed, activityType.rawValue])
                } else {
                    success.call(withArguments: [completed, NSNull()])
                }
            }
            self.presentedSheets.append(controller)
            self.presentSheet(controller, from: presenter)
        }
    }

    private func dismissActionSheet() {
        onMain { [weak self] in
            guard let self, !self.closed, let sheet = self.presentedSheets.last else { return }
            self.forgetSheet(sheet)
            sheet.dismiss(animated: true)
        }
    }

    private func forgetSheet(_ controller: UIViewController?) {
        presentedSheets.removeAll { $0 === controller }
    }

    private func presentSheet(_ controller: UIViewController, from presenter: UIViewController) {
        if presenter.traitCollection.userInterfaceIdiom == .pad, let popover = controller.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = presenter.view.bounds
            popover.permittedArrowDirections = []
        }
        presenter.present(controller, animated: true)
    }

    private func presentedViewController() -> UIViewController? {
        var root: UIViewController?
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            let window = windowScene.windows.first { $0.isKeyWindow } ?? windowScene.windows.first
            if let controller = window?.rootViewController, root == nil || scene.activationState == .foregroundActive {
                root = controller
            }
        }
        var top = root
        while let presented = top?.presentedViewController { top = presented }
        return top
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
