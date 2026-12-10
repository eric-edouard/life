import LifeWire
import LifeUI
import SwiftUI

struct PairOtherOptionsSheet: View {
    var onPreviewFlow: (() -> Void)? = nil
    let onClose: () -> Void

    @State private var pasteRefusal: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            SheetHeader(title: "Other ways to pair", font: .header, close: onClose)

            VStack(spacing: Metrics.Spacing.m) {
                OnboardingNoteCard(
                    icon: .camera,
                    title: "Scan with iPhone Camera",
                    message:
                        "Point your iPhone Camera at the QR code on your computer and tap the yellow banner. No camera access needed here."
                )

                OnboardingNoteCard(
                    icon: .doc,
                    title: "Paste pairing link",
                    message: "Copied the pairing link on your computer? Universal Clipboard shares it to this iPhone."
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

            if let onPreviewFlow {
                Button {
                    onClose()
                    onPreviewFlow()
                } label: {
                    Text("Preview remaining steps")
                        .font(.heading)
                        .foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity)
                        .frame(height: Metrics.tapTarget)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }

            Spacer(minLength: 0)
        }
        .padding(.horizontal, Metrics.gutter)
        .padding(.top, Metrics.Spacing.xl)
        .padding(.bottom, Metrics.Spacing.l)
    }
}
