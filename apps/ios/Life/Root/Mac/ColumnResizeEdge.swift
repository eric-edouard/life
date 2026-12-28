import LifeNavigation
import LifeUI
import SwiftUI

/// Draggable invisible column edge shared by the sidebar, Messaging list and Search results list.
/// No line at rest; shows a quiet 3 × 36 pt grip after a 0.15 s hover (18% fg) or immediately while dragging (30% fg).
struct ColumnResizeEdge: View {
    static let hitWidth: CGFloat = 8
    private static let gripWidth: CGFloat = 3
    private static let gripHeight: CGFloat = 36
    private static let hoverDelay: Duration = .milliseconds(150)
    private static let hoverOpacity = 0.18
    private static let dragOpacity = 0.30

    let label: String
    let accessibilityValue: String
    let currentWidth: Double
    let coordinateSpace: String
    let onDragStart: () -> Void
    let onDragChanged: (Double) -> Void
    let onDragEnded: (Double) -> Void
    let onDragCancelled: () -> Void
    let onReset: () -> Void
    let onAdjust: (Double) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @GestureState private var isDragging = false
    @State private var isHovering = false
    @State private var showHoverGrip = false
    @State private var dragStartWidth: Double?
    @State private var hoverTask: Task<Void, Never>?
    @State private var cursor = ResizeCursor()

    private var gripOpacity: Double {
        if isDragging { return Self.dragOpacity }
        if showHoverGrip { return Self.hoverOpacity }
        return 0
    }

    var body: some View {
        ZStack {
            Color.clear
            Capsule()
                .fill(Palette.fg.opacity(gripOpacity))
                .frame(width: Self.gripWidth, height: Self.gripHeight)
                .animation(reduceMotion ? nil : Motion.standard, value: gripOpacity)
        }
        .frame(width: Self.hitWidth)
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
        .onHover { hovering in
            isHovering = hovering
            cursor.setActive(hovering || isDragging)
            hoverTask?.cancel()
            hoverTask = nil
            if hovering {
                hoverTask = Task {
                    try? await Task.sleep(for: Self.hoverDelay)
                    guard !Task.isCancelled, isHovering else { return }
                    showHoverGrip = true
                }
            } else {
                showHoverGrip = false
            }
        }
        .onChange(of: isDragging) { _, active in
            cursor.setActive(active || isHovering)
            if !active, dragStartWidth != nil {
                dragStartWidth = nil
                onDragCancelled()
            }
        }
        .onDisappear {
            hoverTask?.cancel()
            hoverTask = nil
            if dragStartWidth != nil {
                dragStartWidth = nil
                onDragCancelled()
            }
            cursor.setActive(false)
        }
        .gesture(
            DragGesture(minimumDistance: 1, coordinateSpace: .named(coordinateSpace))
                .updating($isDragging) { _, state, _ in
                    state = true
                }
                .onChanged { value in
                    if dragStartWidth == nil {
                        dragStartWidth = currentWidth
                        onDragStart()
                    }
                    let start = dragStartWidth ?? currentWidth
                    onDragChanged(start + Double(value.translation.width))
                }
                .onEnded { value in
                    let start = dragStartWidth ?? currentWidth
                    dragStartWidth = nil
                    onDragEnded(start + Double(value.translation.width))
                }
        )
        .onTapGesture(count: 2) {
            onReset()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(accessibilityValue)
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment:
                onAdjust(MacColumnLayout.accessibilityStep)
            case .decrement:
                onAdjust(-MacColumnLayout.accessibilityStep)
            @unknown default:
                break
            }
        }
        .accessibilityAction(named: "Reset width") {
            onReset()
        }
    }
}

/// Bridges macOS `NSCursor.resizeLeftRight` into Mac Catalyst with balanced push/pop.
@MainActor
private final class ResizeCursor {
    private var isPushed = false

    func setActive(_ active: Bool) {
        guard active != isPushed else { return }
        guard let cursorClass = NSClassFromString("NSCursor") as? NSObject.Type else { return }
        if active {
            let sel = NSSelectorFromString("resizeLeftRightCursor")
            guard cursorClass.responds(to: sel),
                let cursor = cursorClass.perform(sel)?.takeUnretainedValue() as? NSObject
            else { return }
            let pushSel = NSSelectorFromString("push")
            guard cursor.responds(to: pushSel) else { return }
            cursor.perform(pushSel)
            isPushed = true
        } else {
            let popSel = NSSelectorFromString("pop")
            guard cursorClass.responds(to: popSel) else { return }
            cursorClass.perform(popSel)
            isPushed = false
        }
    }
}
