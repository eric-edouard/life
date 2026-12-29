import SwiftUI

/// One agent at work as a ring: its provider's mark inside, its progress around it in `ai` over a `tint` track. With no
/// figure a quieter arc rests; a finished one closes in `ok` with a check, a stopped one in `muted`. The session pill
/// (`WorkRing`) and the Live Activity draw the same one.
public struct AgentRing: View {
    public enum End { case done, stopped }

    let provider: String?
    let progress: Double?
    let end: End?
    let size: CGFloat
    /// False when something else turns around the mark (`WorkRing`'s spinner).
    let hasArc: Bool
    let hasMark: Bool

    public init(
        provider: String?, progress: Double?, end: End? = nil, size: CGFloat, hasArc: Bool = true, hasMark: Bool = true
    ) {
        (self.provider, self.progress, self.end, self.size) = (provider, progress, end, size)
        (self.hasArc, self.hasMark) = (hasArc, hasMark)
    }

    private var line: CGFloat { hasMark ? max(2, size * 0.1) : 1.6 }
    private var markSize: CGFloat { size * 0.46 }
    private var endInk: Color { end == .done ? Palette.ok : Palette.muted }

    public var body: some View {
        ZStack {
            if hasArc {
                Circle().inset(by: line / 2).stroke(Palette.tint, lineWidth: line)
                arc
            }
            if hasMark { center.transition(.scale(scale: 0.6).combined(with: .opacity)) }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    @ViewBuilder private var center: some View {
        if let end {
            Glyph(end == .done ? .tick : .close, size: markSize).foregroundStyle(endInk)
        } else {
            ProviderMark(driver: provider, size: markSize)
        }
    }

    @ViewBuilder private var arc: some View {
        if end != nil {
            Circle().inset(by: line / 2).stroke(endInk, lineWidth: line)
        } else {
            Circle().inset(by: line / 2)
                .trim(from: 0, to: max(0.04, progress ?? 0.28))
                .stroke(
                    Palette.ai.opacity(progress == nil ? 0.55 : 1), style: StrokeStyle(lineWidth: line, lineCap: .round)
                )
                .rotationEffect(.degrees(-90))
        }
    }
}
