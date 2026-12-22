import LifeUI
import SwiftUI
import Upload

/// A catch-up from the pendant: a bar, what is left on it, and about how long that takes at the pace seen since it
/// connected. Shown only while one runs (`SyncSummary.catchingUp`), never on a routine sync.
struct CatchUpLine: View {
    let progress: CatchUpProgress

    var body: some View {
        // The time left reads the clock: a stall hides it even when nothing new arrives.
        TimelineView(.periodic(from: .now, by: 15)) { timeline in
            VStack(spacing: Metrics.Spacing.s) {
                if let fraction = progress.fraction {
                    ProgressBar(value: fraction)
                } else {
                    Spinner().foregroundStyle(Palette.fg)
                }
                Text(words(now: timeline.date)).font(.line).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("pendant.catchUp")
            }
        }
        .padding(.top, Metrics.Spacing.s)
    }

    private func words(now: Date) -> String {
        guard progress.fraction != nil, let left = progress.left else { return "Checking what is left…" }
        guard left >= 60 else { return "Almost caught up." }
        let amount = "\(Duration.seconds(left).shortWords) of audio left on the pendant"
        return progress.timeLeft(now: now).map { "\(amount), about \($0.roughWords) to catch up." } ?? "\(amount)."
    }
}
