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
                message: GlanceCopy.endToEndEncryptedNyourDataStaysOnYourComputer
            )
        } else {
            CheckLines(
                lines: CheckLine.lines(
                    "dev-life",
                    [GlanceCopy.theLinkIsValid, "Your computer accepts this phone", GlanceCopy.yourThreadIsReady],
                    passed: passed,
                    failedAt: nil,
                    isRunning: passed < 3
                ),
                passedMark: .done
            )
            .padding(Metrics.Spacing.l)
            .card(Palette.card)
        }
    }
}
