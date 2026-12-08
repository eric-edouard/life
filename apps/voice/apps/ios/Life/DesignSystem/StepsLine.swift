import LifeConnector
import LifeUI
import SwiftUI

/// What Life is doing for his ask, one line: "Looking at your calendar" (the verb muted, its object bright, a muted
/// spinner); the thinking mark and "Thinking…" only once something thinks; before that, where his ask stands
/// ("Sending…", "Waiting for your last ask"), with the muted spinner.
struct StepsLine: View {
    var verb: String?
    var what = ""
    var stage = LiveAnswer.Stage.thinking

    private var standing: String {
        switch stage {
        case .sending: UICopy.sending
        case .received: UICopy.received
        case .queued: UICopy.queuedAsk
        case .handed: UICopy.handed
        case .thinking: UICopy.thinking
        }
    }

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            if let verb {
                Spinner(size: .small).foregroundStyle(Palette.muted)
                // The verb is muted and its object bright; the shimmer sweeps the verb.
                HStack(spacing: Metrics.Spacing.xs) {
                    ShimmerText(text: Text(verb))
                    Text(what).foregroundStyle(Palette.fg).fontWeight(.semibold).contentTransition(.opacity)
                }
                .font(.line)
            } else if stage == .thinking {
                ThinkingMark()
                ShimmerText(text: Text(UICopy.thinking)).font(.line)
            } else {
                Spinner(size: .small).foregroundStyle(Palette.muted)
                ShimmerText(text: Text(standing)).font(.line).contentTransition(.opacity)
            }
        }
        .faces(verb ?? "")
        .motion(Motion.standard, value: what)
        .motion(Motion.standard, value: stage)
    }
}
