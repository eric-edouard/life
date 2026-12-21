import LifeUI
import LifeWire
import SwiftUI

/// One agent's turn as a ring (glossary, "agent work overview"): its provider's mark inside, its progress around it in
/// `ai` over a `tint` track, filling on a spring as it moves (`AgentWork.progress`). With no figure the arc turns; a turn
/// silent for an hour keeps a still arc; a finished one closes in `ok` with a check, a stopped one in `muted`. Under
/// Reduce Motion nothing turns: the arc rests.
struct WorkRing: View {
    let work: AgentWork
    var size: CGFloat = 22
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var line: CGFloat { max(2, size * 0.1) }
    private var markSize: CGFloat { size * 0.46 }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let progress = work.progress(at: context.date)
            ZStack {
                Circle().inset(by: line / 2).stroke(Palette.tint, lineWidth: line)
                arc(progress)
                center.transition(.scale(scale: 0.6).combined(with: .opacity))
            }
            .frame(width: size, height: size)
            .animation(Motion.toast, value: progress)
            .animation(Motion.toast, value: work.endedAt)
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder private var center: some View {
        if work.endedAt != nil {
            Image(systemName: work.isDone ? "checkmark" : "xmark")
                .font(.system(size: markSize * 0.95, weight: .bold))
                .foregroundStyle(work.isDone ? Palette.ok : Palette.muted)
        } else {
            ProviderMark(driver: work.runsOn?.driver, size: markSize)
        }
    }

    @ViewBuilder private func arc(_ progress: Double?) -> some View {
        if work.endedAt != nil {
            Circle().inset(by: line / 2).stroke(work.isDone ? Palette.ok : Palette.muted, lineWidth: line)
        } else if let progress {
            Circle().inset(by: line / 2)
                .trim(from: 0, to: max(0.04, progress))
                .stroke(Palette.ai, style: StrokeStyle(lineWidth: line, lineCap: .round))
                .rotationEffect(.degrees(-90))
        } else {
            TurningArc(line: line, isStill: reduceMotion || work.isSilent)
        }
    }
}

/// A short arc going round once every 1.4 s: work under way with no figure yet. Strokes sit inside the ring's frame.
private struct TurningArc: View {
    let line: CGFloat
    let isStill: Bool

    var body: some View {
        TimelineView(.animation(paused: isStill)) { context in
            let turn = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.4) / 1.4
            Circle().inset(by: line / 2)
                .trim(from: 0, to: 0.28)
                .stroke(Palette.ai.opacity(isStill ? 0.55 : 1), style: StrokeStyle(lineWidth: line, lineCap: .round))
                .rotationEffect(.degrees(isStill ? -90 : turn * 360 - 90))
        }
    }
}
