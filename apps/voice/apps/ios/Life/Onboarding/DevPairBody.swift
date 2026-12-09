import LifeUI
import SwiftUI

/// The dev replay's stand-in for the Mac pairing: its note card while confirming, then its checks ticking.
struct DevPairBody: View {
    let isConfirming: Bool
    let passed: Int

    var body: some View {
        if isConfirming {
            OnboardingNoteCard(
                icon: .shield,
                title: "macbook-pro.local",
                message: "End-to-end encrypted.\nYour data stays on your computer."
            )
        } else {
            CheckLines(
                lines: CheckLine.lines(
                    "dev-life",
                    ["The link is valid", "Your computer accepts this phone", "Your thread is ready"],
                    passed: passed,
                    failedAt: nil,
                    isRunning: passed < 3
                ),
                passedMark: .done
            )
            .padding(Metrics.Spacing.l)
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.block))
        }
    }
}
