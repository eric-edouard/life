import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// The Mac Settings navigation column: text-only rows with `Palette.flag` dots on areas needing attention,
/// plus `FixRows` and one quiet foot notice (Update ready or Finish setup) so rows above never shift.
struct SettingsColumn: View {
    let selectedRow: SettingsColumnRow
    let markedAreas: Set<SettingsArea>
    let needs: SettingsNeeds
    let fixes: [RequestForOwner]
    let updateNoticeTitle: String?
    let isUpdateFlagged: Bool
    let topInset: CGFloat
    let onSelect: (SettingsColumnRow) -> Void
    let onOpenPath: (SettingsPath) -> Void

    @AppStorage(DeveloperPage.shownKey) private var showsDeveloper = false
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var selectionSpace

    private var sections: [[SettingsColumnRow]] {
        SettingsColumnRow.macSections(showsDeveloper: showsDeveloper)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    ForEach(Array(sections.enumerated()), id: \.offset) { _, rows in
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            ForEach(rows) { row in
                                rowButton(row)
                            }
                        }
                    }
                }
                .padding(.horizontal, Metrics.Spacing.s)
                .padding(.top, topInset)
                .padding(.bottom, Metrics.Spacing.m)
            }
            .scrollIndicators(.hidden)

            if !fixes.isEmpty || updateNoticeTitle != nil || needs.setup != nil {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    FixRows(fixes: fixes)
                    footNotice
                }
                .padding(.horizontal, Metrics.Spacing.s)
                .padding(.bottom, Metrics.Spacing.m)
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private func rowButton(_ row: SettingsColumnRow) -> some View {
        let isSelected = row == selectedRow
        let isMarked = row.area.map { markedAreas.contains($0) } ?? false
        return Button {
            onSelect(row)
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                Text(row.title)
                    .font(isSelected ? .lineStrong : .line)
                    .foregroundStyle(isSelected ? Palette.fg : Palette.muted)
                    .accessibleLineLimit()
                Spacer(minLength: 0)
                if isMarked {
                    Circle()
                        .fill(Palette.flag)
                        .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                        .accessibilityLabel("Needs attention")
                }
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .frame(maxWidth: .infinity, minHeight: Metrics.toast, alignment: .leading)
            .background {
                if isSelected {
                    if reduceMotion {
                        Capsule().fill(Palette.tint)
                    } else {
                        Capsule()
                            .fill(Palette.tint)
                            .matchedGeometryEffect(id: "settings.column.selection", in: selectionSpace)
                    }
                }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier("settings.column.\(row.rawValue)")
    }

    @ViewBuilder private var footNotice: some View {
        if let updateNoticeTitle {
            footButton(title: updateNoticeTitle, isFlagged: isUpdateFlagged, id: "settings.column.update") {
                onOpenPath(.updates)
            }
        } else if let setup = needs.setup {
            let count = setup.left.count
            let label = count == 1 ? "Finish setup, 1 step left" : "Finish setup, \(count) steps left"
            footButton(title: label, isFlagged: false, id: "settings.column.setup") {
                onOpenPath(.computerSetup)
            }
            .contextMenu {
                ForEach(SettingsReminders.Choice.allCases, id: \.self) { choice in
                    Button(choice.words) {
                        reminders.putAway(SettingsReminders.setup, choice, now: .now)
                    }
                }
            }
        }
    }

    private func footButton(
        title: String, isFlagged: Bool, id: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.s) {
                Text(title)
                    .font(.line)
                    .foregroundStyle(Palette.fg)
                    .accessibleLineLimit()
                Spacer(minLength: 0)
                if isFlagged {
                    Circle()
                        .fill(Palette.flag)
                        .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                }
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .frame(maxWidth: .infinity, minHeight: Metrics.toast, alignment: .leading)
            .background(Palette.tile, in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .accessibilityIdentifier(id)
    }
}
