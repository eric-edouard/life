import CaptureTypes
import LifeUI
import SwiftUI

/// Several pendants heard while pairing a new one: he picks his, closest first. Nothing connects until he does, so a
/// neighbour's pendant is never read. Onboarding and the pair sheet draw the same list.
struct PendantChoices: View {
    let heard: [DiscoveredPendant]
    let choose: (DiscoveredPendant) -> Void
    let rescan: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text("Which one is yours?").font(.bodyStrong).foregroundStyle(Palette.fg)
                Text("Hold yours next to the phone.")
                    .font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: Metrics.Spacing.s) {
                ForEach(Array(heard.enumerated()), id: \.element.id) { index, pendant in
                    OptionCard(
                        title: pendant.name ?? "Pendant", subtitle: index == 0 ? "Closest" : "Farther away",
                        isSelected: false
                    ) { choose(pendant) }
                    .accessibilityIdentifier("pendant.choice.\(index)")
                }
            }
            QuietChip(title: PhoneCopy.scanAgain, look: .pill, action: rescan)
        }
    }
}
