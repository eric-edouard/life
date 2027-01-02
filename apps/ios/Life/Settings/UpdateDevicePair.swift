import LifeUI
import SwiftUI

struct UpdateDevicePair: View {
    let computerVersion: String?
    let computerState: String?
    let phoneVersion: String?
    let phoneState: String?
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.l))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Metrics.Spacing.row))
        layout {
            deviceCell(name: "Computer", version: computerVersion, state: computerState) {
                LaptopPicture().frame(width: Metrics.Settings.updateLaptop)
            }
            deviceCell(name: "Phone", version: phoneVersion, state: phoneState) {
                HandsetPicture().frame(height: Metrics.Settings.updateHandset)
            }
        }
        .padding(.vertical, Metrics.Spacing.s)
    }

    private func deviceCell<Picture: View>(
        name: String, version: String?, state: String?, @ViewBuilder picture: () -> Picture
    ) -> some View {
        VStack(spacing: Metrics.Spacing.s) {
            picture().frame(height: Metrics.Settings.updatePicture, alignment: .bottom)
                .accessibilityHidden(true)
            VStack(spacing: Metrics.Spacing.xs) {
                Text(version ?? "Unknown").font(.settingsFigure).foregroundStyle(Palette.fg)
                    .accessibleLineLimit().minimumScaleFactor(0.5)
                if let state {
                    Text(state).font(.line).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .multilineTextAlignment(.center)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(name)
            .accessibilityValue([version.map { "Version \($0)" }, state].compactMap(\.self).joined(separator: ". "))
        }
        .frame(maxWidth: .infinity)
    }
}

/// Quiet secondary row for a paired helper computer (Variant A: hidden completely for 1-Mac 1-phone users).
