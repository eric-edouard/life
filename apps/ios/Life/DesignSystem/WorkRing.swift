import LifeUI
import LifeWire
import SwiftUI

/// One agent's turn as a ring (glossary, "agent work overview"): its provider's mark inside, its progress around it in
/// `ai` over a `tint` track, filling on a spring as it moves (`AgentWork.progress`). With no figure the arc turns; a turn
/// silent for an hour keeps a still arc; a finished one closes in `ok` with a check, a stopped one in `muted`. Under
/// Reduce Motion nothing turns: the arc rests.
struct WorkRing: View {
    let work: AgentWork
    var diameter: Spinner.Size = .workPill
    private var size: CGFloat { diameter.rawValue }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var line: CGFloat { max(2, size * 0.1) }
    private var markSize: CGFloat { size * 0.46 }

    var body: some View {
        Group {
            if work.endedAt == nil, work.steps == nil, let eta = work.eta, eta > work.since {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    ring(work.progress(at: context.date))
                }
            } else {
                ring(work.progress(at: .now))
            }
        }
        .accessibilityHidden(true)
    }

    private func ring(_ progress: Double?) -> some View {
        ZStack {
            if progress == nil && work.endedAt == nil && !reduceMotion && !work.isSilent {
                Spinner(size: diameter).foregroundStyle(Palette.ai)
            } else {
                Circle().inset(by: line / 2).stroke(Palette.tint, lineWidth: line)
                arc(progress)
            }
            center.transition(.scale(scale: 0.6).combined(with: .opacity))
        }
        .frame(width: size, height: size)
        .animation(Motion.toast, value: progress)
        .animation(Motion.toast, value: work.endedAt)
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
