import LifeTransport
import LifeUI
import SwiftUI
import UIKit

/// The page on his computer under his fingers: a tap presses, one finger scrolls up and down and drags sideways (a
/// slider), a mouse drags either way and its wheel scrolls. The keyboard comes up for the field the page has focused and
/// types into it.
struct BrowserTurnPicture: UIViewRepresentable {
    let image: UIImage
    let view: BrowserTurn.View
    /// The field the keyboard types into; nil: no keyboard.
    let field: BrowserTurn.FocusedField?
    @Binding var turn: BrowserTurn.Flow

    func makeUIView(context _: Context) -> BrowserTurnPictureView { BrowserTurnPictureView() }

    func updateUIView(_ shown: BrowserTurnPictureView, context _: Context) {
        shown.act = { change in change(&turn) }
        shown.show(image, of: view)
        shown.type(into: field)
    }
}

final class BrowserTurnPictureView: RemoteKeysView {
    var act: ((inout BrowserTurn.Flow) -> Void) -> Void = { _ in }

    private let picture = UIImageView()
    /// Where he touched, at once: the page itself answers a look later.
    private let mark = UIView(frame: CGRect(x: 0, y: 0, width: 24, height: 24))
    private var size = CGSize(width: 1, height: 1)
    private var url: String?
    private var field: BrowserTurn.FocusedField?
    /// Set while Life itself puts the keyboard away; any other way is his.
    private var isLettingGo = false
    private var isPointer = false
    private var dragFrom: CGPoint?
    /// A wheel or a trackpad, which glides by itself.
    private var isWheel = false

    private static let keys: [String: BrowserTurn.Key] = [
        "\t": .tab, UIKeyCommand.inputUpArrow: .arrowUp, UIKeyCommand.inputDownArrow: .arrowDown,
        UIKeyCommand.inputLeftArrow: .arrowLeft, UIKeyCommand.inputRightArrow: .arrowRight,
        UIKeyCommand.inputHome: .home, UIKeyCommand.inputEnd: .end, UIKeyCommand.inputDelete: .delete,
    ]

    /// How much of a flick's speed the page still travels, in seconds.
    private static let glide = 0.2

    private lazy var bar: UIToolbar = {
        let bar = UIToolbar(frame: CGRect(x: 0, y: 0, width: Metrics.phoneWidth, height: Metrics.tapTarget))
        bar.items = [
            UIBarButtonItem(
                title: "Next",
                primaryAction: UIAction(title: "Next") { [weak self] _ in
                    self?.act { $0.key(.tab) }
                }),
            .flexibleSpace(),
            UIBarButtonItem(
                title: "Hide",
                primaryAction: UIAction(title: "Hide") { [weak self] _ in _ = self?.resignFirstResponder() }),
        ]
        bar.tintColor = UIColor(Palette.fg)
        bar.sizeToFit()
        return bar
    }()
    override var inputAccessoryView: UIView? { bar }

    override init(frame: CGRect) {
        super.init(frame: frame)
        picture.contentMode = .scaleAspectFit
        addSubview(picture)
        mark.backgroundColor = UIColor(Palette.ai)
        mark.layer.cornerRadius = mark.bounds.width / 2
        mark.alpha = 0
        addSubview(mark)
        isAccessibilityElement = true
        accessibilityTraits = [.image, .allowsDirectInteraction]
        accessibilityIdentifier = AID.browserTurnSurface

        let pan = UIPanGestureRecognizer(target: self, action: #selector(panned))
        pan.allowedScrollTypesMask = .all
        pan.maximumNumberOfTouches = 1
        pan.delegate = self
        for each in [UITapGestureRecognizer(target: self, action: #selector(tapped)), pan] {
            addGestureRecognizer(each)
        }
    }

    @available(*, unavailable) required init?(coder _: NSCoder) { fatalError("made in code") }

    override func layoutSubviews() {
        super.layoutSubviews()
        picture.frame = bounds
    }

    func show(_ image: UIImage, of view: BrowserTurn.View) {
        size = CGSize(width: view.width, height: view.height)
        accessibilityLabel = view.host
        guard image !== picture.image else { return }
        // Another page fades in; the same one changes in place, as it does on the computer.
        let isOtherPage = picture.image != nil && view.url != url
        url = view.url
        guard isOtherPage else {
            picture.image = image
            return
        }
        UIView.transition(
            with: picture, duration: 0.22, options: [.transitionCrossDissolve, .allowUserInteraction]
        ) { self.picture.image = image }
    }

    // MARK: Keyboard

    func type(into next: BrowserTurn.FocusedField?) {
        guard next?.inputType != field?.inputType || (next == nil) != (field == nil) else { return }
        field = next
        let (keyboard, content): (UIKeyboardType, UITextContentType?) =
            switch next?.inputType {
            case .number: (.numberPad, nil)
            case .oneTimeCode: (.numberPad, .oneTimeCode)
            case .tel: (.phonePad, .telephoneNumber)
            case .email: (.emailAddress, .emailAddress)
            case .password, .text, .unknown, nil: (.default, nil)
            }
        (keyboardType, textContentType, isSecureTextEntry) = (keyboard, content, next?.inputType == .password)
        // After this update: the keyboard's coming changes the layout SwiftUI is in the middle of.
        Task {
            if field == nil {
                isLettingGo = true
                _ = resignFirstResponder()
                isLettingGo = false
            } else if isFirstResponder {
                reloadInputViews()
            } else {
                _ = becomeFirstResponder()
            }
        }
    }

    override func insertText(_ text: String) {
        switch text {
        case "\n": act { $0.key(.enter) }
        case "\t": act { $0.key(.tab) }
        default: act { $0.text(text) }
        }
    }
    override func deleteBackward() { act { $0.key(.backspace) } }

    override func resignFirstResponder() -> Bool {
        let didResign = super.resignFirstResponder()
        if didResign, !isLettingGo { act { $0.putInputAway() } }
        return didResign
    }

    override var keyCommands: [UIKeyCommand]? {
        Self.keys.keys.map { input in
            let command = UIKeyCommand(input: input, modifierFlags: [], action: #selector(keyed))
            command.wantsPriorityOverSystemBehavior = true
            return command
        }
    }

    @objc private func keyed(_ command: UIKeyCommand) {
        if let key = command.input.flatMap({ Self.keys[$0] }) { act { $0.key(key) } }
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        action == #selector(paste(_:))
            ? UIPasteboard.general.hasStrings : super.canPerformAction(action, withSender: sender)
    }

    override func paste(_: Any?) {
        let words = (UIPasteboard.general.string ?? "").filter { character in
            !character.unicodeScalars.contains { $0.properties.generalCategory == .control }
        }
        act { $0.text(words) }
    }

    // MARK: Hands

    /// A point of this view on the page, in its own points.
    private func onPage(_ point: CGPoint) -> CGPoint {
        let scale = min(bounds.width / max(size.width, 1), bounds.height / max(size.height, 1))
        guard scale > 0 else { return .zero }
        let left = (bounds.width - size.width * scale) / 2
        let top = (bounds.height - size.height * scale) / 2
        return CGPoint(
            x: min(max((point.x - left) / scale, 0), size.width - 1),
            y: min(max((point.y - top) / scale, 0), size.height - 1))
    }

    private func shows(_ point: CGPoint) {
        mark.layer.removeAllAnimations()
        (mark.center, mark.alpha) = (point, Metrics.Opacity.dim)
    }

    private func fadeMark() { UIView.animate(withDuration: 0.4, delay: 0.15) { self.mark.alpha = 0 } }

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        let point = tap.location(in: self)
        shows(point)
        fadeMark()
        Haptics.play(.light)
        let at = onPage(point)
        act { $0.press(x: at.x, y: at.y) }
    }

    @objc private func panned(_ pan: UIPanGestureRecognizer) {
        let (point, by) = (pan.location(in: self), pan.translation(in: self))
        switch pan.state {
        case .began:
            isWheel = pan.numberOfTouches == 0
            let isDrag = !isWheel && (isPointer || abs(by.x) > abs(by.y))
            dragFrom = isDrag ? CGPoint(x: point.x - by.x, y: point.y - by.y) : nil
            if isDrag { shows(point) }
        case .changed:
            if dragFrom != nil { shows(point) } else { scroll(by, at: point, of: pan) }
        case .ended:
            if let dragFrom {
                let (from, to) = (onPage(dragFrom), onPage(point))
                act { $0.drag(fromX: from.x, fromY: from.y, toX: to.x, toY: to.y) }
                fadeMark()
            } else {
                // A flick goes on a little, as it does on the phone's own pages.
                let (speed, glide) = (pan.velocity(in: self), isWheel ? 0 : Self.glide)
                scroll(CGPoint(x: by.x + speed.x * glide, y: by.y + speed.y * glide), at: point, of: pan)
            }
            dragFrom = nil
        case .cancelled, .failed:
            dragFrom = nil
            fadeMark()
        default: break
        }
    }

    private func scroll(_ by: CGPoint, at point: CGPoint, of pan: UIPanGestureRecognizer) {
        guard by != .zero else { return }
        pan.setTranslation(.zero, in: self)
        let scale = size.width / max(bounds.width, 1)
        let at = onPage(point)
        act { $0.scroll(x: at.x, y: at.y, dx: -by.x * scale, dy: -by.y * scale) }
    }
}

extension BrowserTurnPictureView: UIGestureRecognizerDelegate {
    func gestureRecognizer(_: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        isPointer = touch.type == .indirectPointer
        return true
    }
}
