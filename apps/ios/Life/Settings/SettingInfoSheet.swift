import LifeWire
import LifeUI
import SwiftUI

struct SettingInfoSheet: View {
    let info: Setting.Info

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(info.title).font(.profileName).foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, Metrics.Spacing.xl)
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    block("What it is", info.what)
                    block("What changes", info.effect)
                    block("Default", info.default)
                }
                if let note = info.note {
                    HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                        Glyph(.info, size: 13)
                        Text(note).font(.line).fixedSize(horizontal: false, vertical: true)
                    }
                    .foregroundStyle(Palette.muted)
                    .padding(Metrics.Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.wash, in: .rect(cornerRadius: Metrics.Radius.control))
                    .padding(.top, Metrics.Spacing.xl)
                }
            }
            .padding(.horizontal, Metrics.gutter + Metrics.Spacing.xs)
            .padding(.top, Metrics.Spacing.xl + Metrics.Spacing.xs)
            .padding(.bottom, Metrics.Spacing.xl)
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
        .presentationBackground(Palette.sheet)
    }

    private func block(_ label: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Caps(label)
            Text(text).font(.body15).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
        }
    }
}
