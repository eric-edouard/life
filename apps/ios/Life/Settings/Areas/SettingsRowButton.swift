import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One row that opens something: its name, what it is now, a chevron. It spans the page, its words on the gutter.
struct SettingsRowButton: View {
    let title: String
    var detail: String?
    /// What it is now needs him.
    var isFlagged = false
    var tile: ProductTile?
    var id: String?
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: Metrics.Spacing.m) {
                tile
                SettingsRowWords(title: title, detail: detail, isFlagged: isFlagged)
                    .frame(maxWidth: .infinity, alignment: .leading)
                RowValue()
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
    /// Right under the page's own title, which already leaves the room.
    var isFirst = false

    var body: some View {
        Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            .frame(maxWidth: .infinity, minHeight: isFirst ? nil : Metrics.tapTarget, alignment: .bottomLeading)
            .padding(.top, isFirst ? Metrics.Spacing.zero : Metrics.Spacing.s)
            .padding(.bottom, Metrics.Spacing.xs)
            .accessibilityAddTraits(.isHeader)
    }
}

/// What a page has to say once, centred and quiet.
struct SettingsAside: View {
    let text: String

    var body: some View {
        SettingsNoteLine(text: text).padding(.vertical, Metrics.Spacing.l)
    }
}

/// A quiet centred line inside a page.
struct SettingsNoteLine: View {
    let text: String

    var body: some View {
        Text(text).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity)
    }
}

/// Over what the computer last said, while it can't be reached: old facts never read as now.
struct LastKnownLine: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        if life.isOutOfReach, settings.value != nil {
            SettingsNoteLine(text: "Last known, from before the connection was lost.")
                .padding(.bottom, Metrics.Spacing.m)
        }
    }
}
