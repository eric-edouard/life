import LifeUI
import SwiftUI
import UIKit

/// The system's own Liquid Glass lens, sliding between segments behind labels its owner draws: a trackless
/// `UISegmentedControl` (adapted from MIT-licensed `union-tab-view`), so it follows the finger, springs and morphs as
/// iOS's do. The owner draws the glass track and carries the accessibility.
struct GlassSegments: View {
    let count: Int
    /// Nil: nothing is chosen.
    let selection: Int?
    /// Each segment's width; none, or one not measured yet: equal ones.
    var widths: [CGFloat] = []
    /// The lens's colour: a breath of ink where only glass should show, full ink where the choice must read at once.
    var tint = Palette.fg.opacity(Metrics.Opacity.wash)
    let choose: (Int) -> Void
    /// The chosen one tapped again.
    var reselected: (() -> Void)?
    /// Counts his touches, so a choice its owner didn't take slides back.
    @State private var touches = 0

    var body: some View {
        GeometryReader { space in
            Segments(
                size: space.size, count: count, selection: selection, widths: widths, tint: tint, touches: touches,
                reselected: reselected
            ) {
                choose($0)
                touches += 1
            }
        }
    }
}

@MainActor
private struct Segments: UIViewRepresentable {
    let size: CGSize
    let count: Int
    let selection: Int?
    let widths: [CGFloat]
    let tint: Color
    let touches: Int
    let reselected: (() -> Void)?
    let choose: (Int) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> TracklessSegmentedControl {
        let control = TracklessSegmentedControl(items: Array(repeating: "", count: count))
        control.selectedSegmentIndex = selection ?? UISegmentedControl.noSegment
        control.selectedSegmentTintColor = UIColor(tint)
        control.backgroundColor = .clear
        control.isAccessibilityElement = false
        control.accessibilityElementsHidden = true
        control.onReselect = { [weak coordinator = context.coordinator] in coordinator?.parent.reselected?() }
        control.addTarget(context.coordinator, action: #selector(Coordinator.chosen(_:)), for: .valueChanged)
        let tap = UITapGestureRecognizer(target: control, action: #selector(TracklessSegmentedControl.quickTapped(_:)))
        tap.cancelsTouchesInView = false
        control.addGestureRecognizer(tap)
        return control
    }

    func updateUIView(_ control: TracklessSegmentedControl, context: Context) {
        context.coordinator.parent = self
        control.isEnabled = context.environment.isEnabled
        while control.numberOfSegments < count {
            control.insertSegment(withTitle: "", at: control.numberOfSegments, animated: false)
        }
        while control.numberOfSegments > count {
            control.removeSegment(at: control.numberOfSegments - 1, animated: false)
        }
        for segment in 0..<count {
            // 0 is the control's own word for an equal share.
            let width = widths.count == count && !widths.contains(0) ? widths[segment] : 0
            if control.widthForSegment(at: segment) != width { control.setWidth(width, forSegmentAt: segment) }
        }
        let index = selection ?? UISegmentedControl.noSegment
        if control.selectedSegmentIndex != index { control.selectedSegmentIndex = index }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: TracklessSegmentedControl, context: Context) -> CGSize? {
        size
    }

    final class Coordinator: NSObject {
        var parent: Segments

        init(parent: Segments) { self.parent = parent }

        @MainActor @objc func chosen(_ control: UISegmentedControl) {
            let index = control.selectedSegmentIndex
            guard (0..<parent.count).contains(index) else { return }
            parent.choose(index)
        }
    }
}

/// Hides `UISegmentedControl`'s own track so only the native Liquid Glass lens shows inside the glass its owner draws,
/// keeping tap, drag and a second tap on the chosen one.
private final class TracklessSegmentedControl: UISegmentedControl {
    var onReselect: (() -> Void)?
    private var indexAtTouchDown: Int = UISegmentedControl.noSegment

    override func layoutSubviews() {
        super.layoutSubviews()
        let indicator = subviews.last
        for subview in subviews where subview is UIImageView && subview !== indicator {
            subview.alpha = 0
        }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        indexAtTouchDown = selectedSegmentIndex
        super.touchesBegan(touches, with: event)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        let previous = indexAtTouchDown
        super.touchesEnded(touches, with: event)
        if let touch = touches.first, bounds.contains(touch.location(in: self)),
            previous != UISegmentedControl.noSegment, selectedSegmentIndex == previous,
            segment(at: touch.location(in: self).x) == previous
        {
            onReselect?()
        }
    }

    /// The control itself drops a tap shorter than about a tenth of a second.
    @objc func quickTapped(_ tap: UITapGestureRecognizer) {
        let tapped = segment(at: tap.location(in: self).x)
        guard selectedSegmentIndex != tapped else { return }
        selectedSegmentIndex = tapped
        sendActions(for: .valueChanged)
    }

    private func segment(at x: CGFloat) -> Int {
        var left = effectiveUserInterfaceLayoutDirection == .rightToLeft ? bounds.width - x : x
        for segment in 0..<numberOfSegments {
            let own = widthForSegment(at: segment)
            left -= own > 0 ? own : bounds.width / CGFloat(numberOfSegments)
            if left < 0 { return segment }
        }
        return numberOfSegments - 1
    }
}
