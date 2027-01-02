import LifeTransport
import LifeUI
import SwiftUI

/// Interactive picture surface for a browser turn on the owner's computer (`BrowserTurnStep`): shows the latest JPEG
/// at its natural aspect ratio without layout shifts, forwards both taps and drags (for slider CAPTCHAs) in the
/// picture's own points, and marks each at once. Only the first picture is waited for: he goes on tapping while his
/// computer still answers.
struct BrowserTurnSurface: View {
    let view: BrowserTurn.View?
    let image: UIImage?
    let actions: [BrowserTurn.Action]
    let isChecking: Bool
    let onPress: (Double, Double) -> Void
    let onDrag: (Double, Double, Double, Double) -> Void

    @State private var liveDrag: (start: CGPoint, current: CGPoint)?
    @State private var lastTap: (order: Int, at: CGPoint)?

    /// Reserved aspect box kept until the first picture lands so the card never jumps.
    private static let firstSize = CGSize(width: 304, height: 78)
    private static let markSize: CGFloat = 24
    /// Travel below this threshold counts as a tap; at or above counts as a drag.
    private static let dragThreshold: CGFloat = 8

    var body: some View {
        let size = view.map { CGSize(width: $0.width, height: $0.height) } ?? Self.firstSize
        let isWaiting = image == nil
        Color.clear
            .aspectRatio(size.width / max(size.height, 1), contentMode: .fit)
            .overlay {
                GeometryReader { room in
                    let scale = room.size.width / max(size.width, 1)
                    let maxX = max(0, size.width - 0.01)
                    let maxY = max(0, size.height - 0.01)
                    let clampView: (CGPoint) -> (Double, Double) = { point in
                        (
                            min(max(0, Double(point.x / scale)), maxX),
                            min(max(0, Double(point.y / scale)), maxY),
                        )
                    }
                    let clampRoom: (CGPoint) -> CGPoint = { point in
                        CGPoint(
                            x: min(max(0, point.x), room.size.width),
                            y: min(max(0, point.y), room.size.height))
                    }
                    ZStack {
                        if let image { Image(uiImage: image).resizable().accessibilityHidden(true) }
                        ForEach(Array(actions.enumerated()), id: \.offset) { _, action in
                            switch action {
                            case .press(_, let x, let y):
                                Circle().fill(Palette.ai.opacity(Metrics.Opacity.dim))
                                    .frame(width: Self.markSize, height: Self.markSize)
                                    .position(x: x * scale, y: y * scale)
                            case .drag(_, let fromX, let fromY, let toX, let toY):
                                Path { path in
                                    path.move(to: CGPoint(x: fromX * scale, y: fromY * scale))
                                    path.addLine(to: CGPoint(x: toX * scale, y: toY * scale))
                                }
                                .stroke(
                                    Palette.ai.opacity(Metrics.Opacity.dim),
                                    style: StrokeStyle(lineWidth: 4, lineCap: .round))
                            default:
                                EmptyView()
                            }
                        }
                        if let lastTap {
                            TapPulse(side: Self.markSize).id(lastTap.order).position(lastTap.at)
                        }
                        if let liveDrag {
                            Path { path in
                                path.move(to: liveDrag.start)
                                path.addLine(to: liveDrag.current)
                            }
                            .stroke(
                                Palette.ai.opacity(Metrics.Opacity.dim),
                                style: StrokeStyle(lineWidth: 4, lineCap: .round))
                        }
                    }
                    .contentShape(.rect)
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { value in
                                guard !isWaiting else { return }
                                let dx = value.location.x - value.startLocation.x
                                let dy = value.location.y - value.startLocation.y
                                if hypot(dx, dy) >= Self.dragThreshold {
                                    liveDrag = (clampRoom(value.startLocation), clampRoom(value.location))
                                }
                            }
                            .onEnded { value in
                                liveDrag = nil
                                guard !isWaiting else { return }
                                Haptics.play(.light)
                                let dx = value.location.x - value.startLocation.x
                                let dy = value.location.y - value.startLocation.y
                                if hypot(dx, dy) >= Self.dragThreshold {
                                    let from = clampView(value.startLocation)
                                    let to = clampView(value.location)
                                    onDrag(from.0, from.1, to.0, to.1)
                                } else {
                                    lastTap = ((lastTap?.order ?? 0) + 1, clampRoom(value.location))
                                    let at = clampView(value.location)
                                    onPress(at.0, at.1)
                                }
                            })
                }
            }
            .overlay {
                if isWaiting {
                    ZStack {
                        Palette.tile
                        Spinner().foregroundStyle(Palette.fg)
                    }
                    .transition(Motion.fade)
                }
            }
            .overlay(alignment: .topTrailing) {
                if isChecking, !isWaiting {
                    Spinner(size: .small).foregroundStyle(Palette.fg)
                        .padding(Metrics.Spacing.compact)
                        // Solid: the picture under it is the site's own, often white.
                        .background(Palette.sheet, in: .circle)
                        .padding(Metrics.Spacing.xs)
                        .allowsHitTesting(false)
                        .transition(Motion.fade)
                }
            }
            .motion(Motion.standard, value: isWaiting)
            .motion(Motion.standard, value: isChecking)
            .clipShape(.rect(cornerRadius: Metrics.Radius.control, style: .continuous))
            .frame(maxWidth: size.width)
            .accessibilityElement(children: .ignore)
            // VoiceOver lets his touches through: where he presses or drags is the answer.
            .accessibilityAddTraits([.isImage, .allowsDirectInteraction])
            .accessibilityValue(isChecking ? "Your computer is still answering" : "")
    }
}

/// A tap taken, seen past his finger as it lifts, however soon his computer answers: one mark that opens and fades. Under
/// Reduce Motion only the tap's still mark shows.
private struct TapPulse: View {
    let side: CGFloat
    @State private var isOver = false

    var body: some View {
        Circle().fill(Palette.ai.opacity(Metrics.Opacity.dim))
            .frame(width: side, height: side)
            .scaleEffect(isOver ? 2 : 1)
            .opacity(isOver ? 0 : 1)
            .onAppear { Motion.animate { isOver = true } }
            .allowsHitTesting(false)
    }
}
