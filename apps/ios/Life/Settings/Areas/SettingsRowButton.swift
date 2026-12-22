import LifeUI
import SwiftUI

/// One row that opens something: its name, what it is now, a chevron. It spans the page, its words on the gutter.
struct SettingsRowButton: View {
    let title: String
    var detail: String?
    var id: String?
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
                    if let detail { Text(detail).font(.line).foregroundStyle(Palette.muted).lineLimit(3) }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.forward").font(.heading).foregroundStyle(Palette.muted)
                    .accessibilityHidden(true)
            }
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.row)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .identified(id)
    }
}

/// A group's name over its rows.
struct SettingsGroupTitle: View {
    let title: String

    var body: some View {
        Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .bottomLeading)
            .padding(.top, Metrics.Spacing.s)
            .accessibilityAddTraits(.isHeader)
    }
}

/// What a page has to say once, centred and quiet.
struct SettingsAside: View {
    let text: String

    var body: some View {
        Text(text).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.l)
    }
}
