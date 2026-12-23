import LifeWire
import LifeUI
import SwiftUI

/// What a row gives him, made up (the design's small examples): a notification, a heard line, a conversation's place, a
/// dictated line, a night and a run.
struct PermissionPreviewCard: View {
    let access: PhoneAccess

    var body: some View {
        switch access {
        case .notifications:
            // Realistic standalone iOS notification banner directly on `Palette.card` (zero nested boxes or headers).
            HStack(alignment: .center, spacing: Metrics.Spacing.m) {
                ZStack {
                    RoundedRectangle(cornerRadius: Metrics.Radius.control * 0.75)
                        .fill(Palette.fg)
                        .frame(width: Metrics.permissionDisc, height: Metrics.permissionDisc)
                    Glyph(.life, size: 17)
                        .foregroundStyle(Palette.on)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    HStack {
                        Text(GlanceCopy.life).font(.lineStrong).foregroundStyle(Palette.fg)
                        Spacer(minLength: 0)
                        Text("now").font(.meta).foregroundStyle(Palette.muted)
                    }
                    Text("Maya asked if Friday still works. Your reply is ready.")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.content)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.sheet))

        case .pendant:
            EmptyView()

        case .location:
            // Compact single-row place tag preview.
            HStack(spacing: Metrics.Spacing.m) {
                Glyph(.pin, size: 17)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.permissionDisc, height: Metrics.permissionDisc)
                    .background(Palette.tint, in: .circle)
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text("Café Lumen")
                        .font(.bodyStrong)
                        .foregroundStyle(Palette.fg)
                    Text("Coffee with Maya · Tue 10:20")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.sheet))

        case .microphone:
            // Miniature echo of Life's own dictation input pill with the exact `Glyph(.mic)` mark.
            HStack(spacing: Metrics.Spacing.m) {
                Text("“Remind me to call the plumber at nine.”")
                    .font(.line)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Glyph(.mic, size: 17)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.permissionDisc, height: Metrics.permissionDisc)
                    .background(Palette.tint, in: .circle)
            }
            .padding(.leading, Metrics.Spacing.l)
            .padding(.trailing, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pillFill(Palette.card)

        case .health:
            // Two compact side-by-side borderless stat cards.
            HStack(spacing: Metrics.Spacing.m) {
                compactHealthTile(icon: .moon, value: "7 h 10", label: "Sleep")
                compactHealthTile(icon: .pulse, value: "5.2 km", label: "Run")
            }
        }
    }

    private func compactHealthTile(icon: Glyph.Mark, value: String, label: String) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(icon, size: 14)
                    .foregroundStyle(Palette.muted)
                Text(label)
                    .font(.metaStrong)
                    .foregroundStyle(Palette.muted)
            }
            Text(value)
                .font(.header)
                .foregroundStyle(Palette.fg)
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.content)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.card)
    }
}
