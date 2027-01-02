import LifeNavigation
import LifeSettingsMeta
import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// A limit he drags: how full the bar is, is its number. The number moves with the finger from where it stands, so a
/// touch alone changes nothing, and it is kept once he lets go.
struct DragBar: View {
    let setting: Setting
    let value: Double
    let range: ClosedRange<Double>
    var height = Metrics.Settings.dragBar
    /// What the bar lies on, which its handle is cut out of.
    var ground = Palette.bg
    /// The number under his finger; nil while he isn't dragging.
    @Binding var dragged: Double?
    /// What a tap on it opens; nil where nothing is left to open.
    var open: (() -> Void)?
    let set: (Double) -> Void

    @State private var width: CGFloat = 0
    /// Where the number stood when he took hold of it.
    @State private var held: Double?
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        let shown = dragged ?? value
        let limit = WorkLimit(setting.key)
        VStack(spacing: Metrics.Spacing.s) {
            track(shown, isCounted: limit?.isCounted == true)
                .frame(height: height)
                .clipShape(.capsule)
                .contentShape(.capsule)
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.width
                } action: {
                    width = $0
                }
                .onTapGesture { if isEnabled { open?() } }
                .gesture(SidewaysDrag(began: { held = isEnabled ? value : nil }, moved: move, ended: letGo))
                .accessibilityElement()
                .accessibilityAddTraits(.isButton)
                // Without a page to open, it is only dragged.
                .accessibilityRemoveTraits(open == nil ? .isButton : [])
                .accessibilityLabel(setting.label)
                .accessibilityValue(WorkLimit.words(shown, of: setting))
                .accessibilityAdjustableAction { direction in
                    let next = SpendingLimits.step(value, up: direction == .increment, in: range)
                    if next != value { set(next) }
                }
            if let limit { ends(limit) }
        }
        .haptic(.selection, trigger: dragged) { _, now in now != nil }
    }

    @ViewBuilder private func track(_ shown: Double, isCounted: Bool) -> some View {
        if isCounted {
            let blocks = WorkLimit.blocks(shown, in: range)
            HStack(spacing: Metrics.Spacing.tight) {
                ForEach(0..<blocks.all, id: \.self) { index in
                    Rectangle().fill(index < blocks.full ? Palette.ai : Palette.line)
                }
            }
            .motion(Motion.standard, value: blocks.full)
        } else {
            let filled = CGFloat(WorkLimit.fraction(shown, in: range)) * width
            let last = max(Metrics.Spacing.s, width - Metrics.Settings.dragHandleInset)
            let handle = min(last, max(Metrics.Spacing.s, filled - Metrics.Settings.dragHandleInset))
            ZStack(alignment: .leading) {
                Rectangle().fill(Palette.line)
                Rectangle().fill(Palette.ai).frame(width: filled)
                Capsule().fill(ground).frame(width: Metrics.Settings.dragHandle)
                    .padding(.vertical, Metrics.Spacing.row).offset(x: handle)
            }
            .motion(dragged == nil ? Motion.standard : nil, value: shown)
        }
    }

    private func ends(_ limit: WorkLimit) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.content) {
            Text(limit.low).frame(maxWidth: .infinity, alignment: .leading)
            Text(limit.high).multilineTextAlignment(.trailing).frame(maxWidth: .infinity, alignment: .trailing)
        }
        .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        .accessibilityHidden(true)
    }

    private func move(_ points: CGFloat) {
        guard let held, width > 0 else { return }
        dragged = WorkLimit.dragged(from: held, by: Double(points / width), in: range)
    }

    /// Kept when he lifts his finger; dropped when the system took the touch away.
    private func letGo(_ isKept: Bool) {
        if isKept, let dragged, dragged != value { set(dragged) }
        (dragged, held) = (nil, nil)
    }
}

/// A finger moving sideways alone. The page's scroll and the swipe back wait for it to say it isn't one, so dragging a
/// number never moves the page, and scrolling over it never moves the number.
private struct SidewaysDrag: UIGestureRecognizerRepresentable {
    let began: () -> Void
    /// How far from where it began.
    let moved: (CGFloat) -> Void
    let ended: (_ isKept: Bool) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began: began()
        case .changed: moved(recognizer.translation(in: nil).x)
        case .ended: ended(true)
        case .cancelled, .failed: ended(false)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
            let speed = pan.velocity(in: nil)
            return abs(speed.x) > abs(speed.y)
        }

        /// The edge of the screen stays the way back.
        func gestureRecognizer(
            _ recognizer: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer
        ) -> Bool {
            other is UIScreenEdgePanGestureRecognizer
        }

        func gestureRecognizer(
            _ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
        ) -> Bool {
            other is UIPanGestureRecognizer && !(other is UIScreenEdgePanGestureRecognizer)
        }
    }
}
