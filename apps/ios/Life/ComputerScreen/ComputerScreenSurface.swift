import LifeTransport
import LifeWire
import SwiftUI
import UIKit

/// The computer's screen under his fingers: one finger taps, or moves a picture he zoomed; a held one drags; two scroll,
/// tap for the other click, or pinch. The keyboard types into it.
struct ComputerScreenSurface: UIViewRepresentable {
    let picture: ComputerScreenPicture
    let hands: ComputerScreenHands
    let screen: ComputerScreen.Screen
    let focus: ComputerScreenFocus
    /// What the bars cover of it.
    let bars: ComputerScreenFocusTransform.Bars

    func makeUIView(context _: Context) -> ComputerScreenScroll {
        ComputerScreenScroll(picture: picture, hands: hands, focus: focus)
    }

    func updateUIView(_ scroll: ComputerScreenScroll, context _: Context) {
        let target = focus.target(on: screen)
        scroll.shows = .init(
            size: CGSize(width: screen.width, height: screen.height), target: target,
            bars: target == nil ? .init() : bars)
        scroll.type(hands.isTyping)
    }
}

final class ComputerScreenScroll: UIScrollView, UIScrollViewDelegate {
    private let hands: ComputerScreenHands
    private let shown: TypedView
    private let focus: ComputerScreenFocus

    struct Shows: Equatable {
        /// The picture's own size: it is fitted whole at zoom 1.
        var size = CGSize.zero
        /// The part a card frames, until he moves away from it.
        var target: RequestForOwner.Option.ComputerFocus?
        var bars = ComputerScreenFocusTransform.Bars()
    }
    var shows = Shows() { didSet { if shows != oldValue { refit() } } }
    private var fitted = (shows: Shows(), bounds: CGSize.zero)

    init(picture: ComputerScreenPicture, hands: ComputerScreenHands, focus: ComputerScreenFocus) {
        (self.hands, self.focus) = (hands, focus)
        shown = TypedView(picture: picture, hands: hands)
        super.init(frame: .zero)
        backgroundColor = .clear
        (minimumZoomScale, maximumZoomScale) = (1, 12)
        (showsVerticalScrollIndicator, showsHorizontalScrollIndicator) = (false, false)
        contentInsetAdjustmentBehavior = .never
        if #available(iOS 26.0, *) {
            topEdgeEffect.isHidden = true
            bottomEdgeEffect.isHidden = true
        }
        // Two fingers are the computer's scroll.
        panGestureRecognizer.maximumNumberOfTouches = 1
        delegate = self
        addSubview(shown)
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        let secondary = UITapGestureRecognizer(target: self, action: #selector(tappedWithTwo))
        secondary.numberOfTouchesRequired = 2
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
        let scroll = UIPanGestureRecognizer(target: self, action: #selector(scrolled))
        (scroll.minimumNumberOfTouches, scroll.maximumNumberOfTouches) = (2, 2)
        for each in [tap, secondary, hold, scroll] { shown.addGestureRecognizer(each) }
        // A new surface opens on the card's part.
        focus.isAway = false
        focus.reframe = { [weak self] in self?.reframe() }
    }

    @available(*, unavailable) required init?(coder _: NSCoder) { fatalError("made in code") }

    func type(_ isTyping: Bool) {
        guard isTyping != shown.isFirstResponder else { return }
        // After this update: the keyboard's coming changes the layout SwiftUI is in the middle of.
        Task { [shown] in _ = isTyping ? shown.becomeFirstResponder() : shown.resignFirstResponder() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != fitted.bounds { refit() }
        centre()
    }

    private func refit() {
        let size = shows.size
        guard size.width > 0, size.height > 0, bounds.width > 0, bounds.height > 0 else { return }
        // The keyboard or a turn of the phone keeps what he was looking at.
        let isSamePicture = fitted.shows.size == size && fitted.shows.target == shows.target
        let held = isSamePicture && zoomScale > minimumZoomScale ? (zoomScale, middle) : nil
        fitted = (shows, bounds.size)
        zoomScale = 1
        let scale = min(bounds.width / size.width, bounds.height / size.height)
        shown.frame = CGRect(x: 0, y: 0, width: size.width * scale, height: size.height * scale)
        contentSize = shown.frame.size
        centre()
        if let framing, !focus.isAway {
            place(framing)
        } else if let (zoom, middle) = held {
            place(
                .init(
                    zoomScale: zoom, centre: middle, contentSize: shown.bounds.size, viewportSize: bounds.size,
                    bars: shows.bars))
        }
    }

    /// The middle of what he sees, in fractions of the picture, as it was last fitted.
    private var middle: CGPoint {
        let (bars, room) = (fitted.shows.bars, fitted.bounds)
        return CGPoint(
            x: (contentOffset.x + room.width / 2) / max(contentSize.width, 1),
            y: (contentOffset.y + (room.height + bars.top - bars.bottom) / 2) / max(contentSize.height, 1))
    }

    /// Where the card's part sits; nil: none to frame.
    private var framing: ComputerScreenFocusTransform? {
        shows.target.map {
            .init(
                focus: $0, contentSize: shown.bounds.size, viewportSize: bounds.size, minZoom: minimumZoomScale,
                maxZoom: maximumZoomScale, bars: shows.bars)
        }
    }

    private func place(_ transform: ComputerScreenFocusTransform) {
        zoomScale = transform.zoomScale
        centre()
        contentOffset = transform.contentOffset
    }

    private func reframe() {
        guard let framing else { return }
        focus.isAway = false
        // A picture still gliding stops here.
        setContentOffset(contentOffset, animated: false)
        guard !UIAccessibility.isReduceMotionEnabled else {
            place(framing)
            return
        }
        UIView.animate(springDuration: 0.35, bounce: 0) { self.place(framing) }
    }

    private func centre() {
        let room = ComputerScreenFocusTransform.insets(
            contentSize: contentSize, viewportSize: bounds.size, bars: shows.bars)
        contentInset = UIEdgeInsets(top: room.top, left: room.side, bottom: room.bottom, right: room.side)
    }

    func viewForZooming(in _: UIScrollView) -> UIView? { shown }
    func scrollViewDidZoom(_: UIScrollView) {
        centre()
        noteAway()
    }
    func scrollViewDidScroll(_: UIScrollView) { noteAway() }

    /// Only his fingers move him away, never a layout.
    private func noteAway() {
        guard isTracking || isDecelerating || isZooming, let framing else { return }
        let isAway = !framing.isNear(zoomScale: zoomScale, contentOffset: contentOffset, viewportSize: bounds.size)
        if isAway != focus.isAway { focus.isAway = isAway }
    }

    /// Where a gesture is on the computer's screen, in fractions of it.
    private func place(_ gesture: UIGestureRecognizer) -> CGPoint {
        let point = gesture.location(in: shown)
        return CGPoint(
            x: min(max(point.x / max(shown.bounds.width, 1), 0), 1),
            y: min(max(point.y / max(shown.bounds.height, 1), 0), 1))
    }

    @objc private func tapped(_ tap: UITapGestureRecognizer) { hands.tap(place(tap), at: CACurrentMediaTime()) }
    @objc private func tappedWithTwo(_ tap: UITapGestureRecognizer) { hands.secondaryTap(place(tap)) }

    @objc private func held(_ hold: UILongPressGestureRecognizer) {
        switch hold.state {
        case .began: hands.press(place(hold))
        case .changed: hands.drag(place(hold))
        // Cut short (a call, the page going) lets go all the same.
        case .ended, .cancelled, .failed: hands.release(place(hold))
        default: break
        }
    }

    @objc private func scrolled(_ pan: UIPanGestureRecognizer) {
        guard pan.state == .changed else { return }
        let by = pan.translation(in: self)
        pan.setTranslation(.zero, in: self)
        hands.scroll(by, at: place(pan))
    }
}

/// The picture itself, which the iPhone's keyboard types into: each key goes to the computer, nothing is kept here.
private final class TypedView: UIView, UIKeyInput {
    private let picture: ComputerScreenPicture
    private let hands: ComputerScreenHands

    // The computer's own fields correct and capitalise.
    var autocorrectionType = UITextAutocorrectionType.no
    var autocapitalizationType = UITextAutocapitalizationType.none
    var spellCheckingType = UITextSpellCheckingType.no
    var smartQuotesType = UITextSmartQuotesType.no
    var smartDashesType = UITextSmartDashesType.no
    var smartInsertDeleteType = UITextSmartInsertDeleteType.no

    init(picture: ComputerScreenPicture, hands: ComputerScreenHands) {
        (self.picture, self.hands) = (picture, hands)
        super.init(frame: .zero)
        layer.addSublayer(picture.layer)
        isAccessibilityElement = true
        accessibilityLabel = "Your computer’s screen"
        accessibilityTraits = [.image, .allowsDirectInteraction]
        accessibilityIdentifier = AID.computerScreenSurface
    }

    @available(*, unavailable) required init?(coder _: NSCoder) { fatalError("made in code") }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        picture.layer.frame = bounds
        CATransaction.commit()
    }

    override var canBecomeFirstResponder: Bool { true }
    /// Something is always there to delete: the computer knows.
    var hasText: Bool { true }
    func insertText(_ text: String) { hands.type(text) }
    func deleteBackward() { hands.press("delete") }

    override func resignFirstResponder() -> Bool {
        hands.isTyping = false
        return super.resignFirstResponder()
    }
}
