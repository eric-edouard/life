import LifeWire
import LifeUI
import SwiftUI

/// "I don’t see a code": where the computer shows it, and the way without the camera here.
struct PairOtherOptionsSheet: View {
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            SheetHeader(title: PhoneCopy.pairWhereTitle, font: .header, close: onClose)

            HStack(spacing: Metrics.Spacing.l) {
                Glyph(.life, size: Metrics.Spacing.xl)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
                    .accessibilityHidden(true)
                Text(PhoneCopy.pairWhereMessage).font(.onboardingLead).foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // No paste option: the Mac's setup shows a QR and a code, never a link to copy.
            OnboardingNoteCard(
                icon: .camera,
                title: PhoneCopy.pairCameraScanTitle,
                message: PhoneCopy.pairCameraScanMessage
            )

            // A computer that is gone: its backup opens with this, on the new one.
            BackupKeyRows()

            Spacer(minLength: 0)
        }
        .padding(.horizontal, Metrics.gutter)
        .padding(.top, Metrics.Spacing.xl)
        .padding(.bottom, Metrics.Spacing.l)
    }
}
