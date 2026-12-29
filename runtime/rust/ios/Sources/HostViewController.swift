import CoreGraphics
import UIKit

final class UniKitRenderView: UIView, UIKeyInput {
    var editor: Int?
    var onEdit: ((Int, String, String) -> Void)?
    var isSecureTextEntry = false
    var hasText: Bool { editor != nil }
    override var canBecomeFirstResponder: Bool { editor != nil }

    func insertText(_ text: String) {
        guard let editor else { return }
        if text == "\n" { onEdit?(editor, "key", "Enter") }
        else { onEdit?(editor, "commit", text) }
    }

    func deleteBackward() {
        if let editor { onEdit?(editor, "key", "Backspace") }
    }

    func keyboard(_ tag: Int?, secure: Bool) {
        guard editor != tag || secure != isSecureTextEntry else { return }
        editor = tag
        isSecureTextEntry = secure
        if tag == nil { resignFirstResponder() }
        else if isFirstResponder { reloadInputViews() }
        else { becomeFirstResponder() }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = true
        backgroundColor = .white
        layer.contentsGravity = .resize
        layer.magnificationFilter = .nearest
        layer.minificationFilter = .linear
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    func display(_ image: CGImage) {
        layer.contents = image
    }
}

final class HostViewController: UIViewController {
    private let renderView = UniKitRenderView()
    let bridge = HostBridge()
    private var panOrigin: CGPoint = .zero

    override func loadView() {
        view = renderView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (controller: HostViewController, _: UITraitCollection) in
            controller.bridge.setAppearance(dark: controller.traitCollection.userInterfaceStyle == .dark)
        }

        renderView.onEdit = { [weak self] tag, operation, value in
            self?.bridge.edit(tag: tag, operation: operation, value: value)
        }
        bridge.onKeyboard = { [weak self] tag, secure in
            self?.renderView.keyboard(tag, secure: secure)
        }
        bridge.onFrame = { [weak self] image in
            self?.renderView.display(image)
        }

        let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
        renderView.addGestureRecognizer(tap)

        let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        pan.maximumNumberOfTouches = 1
        renderView.addGestureRecognizer(pan)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let bounds = renderView.bounds
        let width = UInt32(max(0, Int(bounds.width.rounded())))
        let height = UInt32(max(0, Int(bounds.height.rounded())))
        guard width > 0, height > 0 else { return }
        let scale = Double(view.window?.screen.scale ?? UIScreen.main.scale)
        bridge.setAppearance(dark: traitCollection.userInterfaceStyle == .dark)
        bridge.startOrResize(width: width, height: height, scale: scale, insets: renderView.safeAreaInsets)
    }

    @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
        guard gesture.state == .ended else { return }
        let point = gesture.location(in: renderView)
        bridge.sendTap(x: Double(point.x), y: Double(point.y))
    }

    @objc private func handlePan(_ gesture: UIPanGestureRecognizer) {
        switch gesture.state {
        case .began:
            let loc = gesture.location(in: renderView)
            let translation = gesture.translation(in: renderView)
            panOrigin = CGPoint(x: loc.x - translation.x, y: loc.y - translation.y)
            gesture.setTranslation(.zero, in: renderView)
            bridge.sendDrag(
                pointX: Double(panOrigin.x),
                pointY: Double(panOrigin.y),
                deltaX: Double(-translation.x),
                deltaY: Double(-translation.y)
            )
        case .changed:
            let translation = gesture.translation(in: renderView)
            gesture.setTranslation(.zero, in: renderView)
            bridge.sendDrag(
                pointX: Double(panOrigin.x),
                pointY: Double(panOrigin.y),
                deltaX: Double(-translation.x),
                deltaY: Double(-translation.y)
            )
        default:
            break
        }
    }
}
