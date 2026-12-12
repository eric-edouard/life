import LifeWire
import LifeUI
import SwiftUI

struct PairOtherOptionsSheet: View {
    let onClose: () -> Void

    @State private var pasteRefusal: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            SheetHeader(title: PhoneCopy.pairOtherWaysTitle, font: .header, close: onClose)

            VStack(spacing: Metrics.Spacing.m) {
                OnboardingNoteCard(
                    icon: .camera,
                    title: PhoneCopy.pairCameraScanTitle,
                    message: PhoneCopy.pairCameraScanMessage
                )

                OnboardingNoteCard(
                    icon: .doc,
                    title: PhoneCopy.pairPasteLinkTitle,
                    message: PhoneCopy.pairPasteLinkMessage
                ) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        PairLinkPaste(refusal: $pasteRefusal, isLarge: true, onAccepted: onClose)
                            .tint(Palette.card)
                            .foregroundStyle(Palette.fg)
                        if let pasteRefusal {
                            Text(pasteRefusal)
                                .font(.line)
                                .foregroundStyle(Palette.flag)
                        }
                    }
                }
            }

            Spacer(minLength: 0)
        }
        .padding(.horizontal, Metrics.gutter)
        .padding(.top, Metrics.Spacing.xl)
        .padding(.bottom, Metrics.Spacing.l)
    }
}
