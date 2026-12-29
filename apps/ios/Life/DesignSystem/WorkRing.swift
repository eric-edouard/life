import LifeUI
import LifeWire
import SwiftUI

/// One agent's turn as a ring (glossary, "agent work overview"): `AgentRing` from what Life says of it, its progress
/// filling on a spring as it moves (`AgentWork.progress`). With no figure the arc turns; a turn silent for an hour keeps
/// a still arc. Under Reduce Motion nothing turns: the arc rests.
struct WorkRing: View {
    let work: AgentWork
    /// `.pillRow` is too small for its provider's mark: the ring alone.
    let diameter: Spinner.Size
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
        let turns = progress == nil && work.endedAt == nil && !reduceMotion && !work.isSilent
        return ZStack {
            if turns { Spinner(size: diameter).foregroundStyle(Palette.ai) }
            AgentRing(
                provider: work.runsOn?.driver, progress: progress,
                end: work.endedAt == nil ? nil : work.isDone ? .done : .stopped, size: diameter.rawValue,
                hasArc: !turns,
                hasMark: diameter != .pillRow
            )
        }
        .animation(Motion.toast, value: progress)
        .animation(Motion.toast, value: work.endedAt)
    }
}
