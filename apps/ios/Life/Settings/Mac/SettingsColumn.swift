import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// The Mac Settings navigation column: one "Search or ask" field on top, text-only rows with `Palette.flag` dots on
/// areas needing attention, plus `FixRows` and one quiet foot notice (Update ready or Finish setup) so rows above never
/// shift.
struct SettingsColumn: View {
    let selectedRow: SettingsColumnRow
    let markedAreas: Set<SettingsArea>
    let needs: SettingsNeeds
    let fixes: [RequestForOwner]
    let updateNoticeTitle: String?
    let isUpdateFlagged: Bool
    let topInset: CGFloat
    @Binding var search: SettingsSearchSelection<SettingsFind.Target>
    let searchMatches: [SettingsFind]
    let onSelect: (SettingsColumnRow) -> Void
    let onOpenPath: (SettingsPath) -> Void
    let onSelectSearchResult: (SettingsFind) -> Void
    let onAskLife: (String) -> Void
    let onEscape: () -> Void

    @AppStorage(DeveloperPage.shownKey) private var showsDeveloper = false
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var selectionSpace

    private var sections: [[SettingsColumnRow]] {
        SettingsColumnRow.macSections(showsDeveloper: showsDeveloper)
    }

    private var matchIDs: [SettingsFind.Target] {
        searchMatches.map(\.target)
    }

    private var resolvedSelection: SettingsSearchSelection<SettingsFind.Target>.Selection {
        search.resolved(in: matchIDs)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            searchField
                .padding(.horizontal, Metrics.Spacing.s)
                .padding(.top, topInset)
                .padding(.bottom, Metrics.Spacing.m)

            ScrollViewReader { scrollProxy in
                ScrollView {
                    if search.isActive {
                        searchResultsList
                            .padding(.horizontal, Metrics.Spacing.s)
                            .padding(.bottom, Metrics.Spacing.m)
                    } else {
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
                        .padding(.bottom, Metrics.Spacing.m)
                    }
                }
                .scrollIndicators(.hidden)
                .onChange(of: resolvedSelection) { _, next in
                    guard next != .unselected else { return }
                    scrollProxy.scrollTo(next, anchor: .center)
                }
            }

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

    private var searchField: some View {
        let queryBinding = Binding(
            get: { search.query },
            set: { search.updateQuery($0) }
        )
        return HStack(spacing: Metrics.Spacing.s) {
            Glyph(.search, size: 14)
                .foregroundStyle(Palette.muted)
                .accessibilityHidden(true)
            TextField("Search or ask", text: queryBinding)
                .font(.line)
                .foregroundStyle(Palette.fg)
                .textFieldStyle(.plain)
                .submitLabel(.go)
                .onSubmit { activateSelectedSearchRow(isRepeat: false) }
                .onKeyPress(keys: [.return], phases: [.repeat]) { _ in .handled }
                .onKeyPress(.upArrow) {
                    guard search.isActive else { return .ignored }
                    search.move(-1, in: matchIDs)
                    return .handled
                }
                .onKeyPress(.downArrow) {
                    guard search.isActive else { return .ignored }
                    search.move(1, in: matchIDs)
                    return .handled
                }
                .onKeyPress(.escape) {
                    onEscape()
                    return .handled
                }
                .accessibilityIdentifier("settings.column.search")
            if !search.query.isEmpty {
                Button {
                    search.clearIfActive()
                } label: {
                    Glyph(.close, size: 12)
                        .foregroundStyle(Palette.muted)
                        .frame(width: Metrics.Spacing.xl, height: Metrics.Spacing.xl)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
                .accessibilityIdentifier("settings.column.search.clear")
            }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .frame(maxWidth: .infinity, minHeight: Metrics.toast, alignment: .leading)
        .background(Palette.tile, in: .capsule)
    }

    private var searchResultsList: some View {
        let active = resolvedSelection
        let queryText = search.trimmedQuery
        return VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ForEach(Array(searchMatches.enumerated()), id: \.element.id) { index, item in
                let rowSelection = SettingsSearchSelection<SettingsFind.Target>.Selection.result(item.target)
                let isHighlighted = active == rowSelection
                Button {
                    onSelectSearchResult(item)
                } label: {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        Text(item.title)
                            .font(isHighlighted ? .lineStrong : .line)
                            .foregroundStyle(Palette.fg)
                            .accessibleLineLimit()
                        if let detail = item.detail, !detail.isEmpty {
                            Text(detail)
                                .font(.meta)
                                .foregroundStyle(Palette.muted)
                                .accessibleLineLimit()
                        }
                    }
                    .padding(.horizontal, Metrics.Spacing.m)
                    .padding(.vertical, Metrics.Spacing.xs)
                    .frame(maxWidth: .infinity, minHeight: Metrics.toast, alignment: .leading)
                    .background(
                        isHighlighted ? Palette.tint : Color.clear, in: .rect(cornerRadius: Metrics.Radius.block)
                    )
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .accessibilityAddTraits(isHighlighted ? .isSelected : [])
                .accessibilityIdentifier(item.accessibilityID ?? "settings.search.result.\(index)")
                .id(rowSelection)
            }

            let askSelection = SettingsSearchSelection<SettingsFind.Target>.Selection.askLife
            let isAskHighlighted = active == askSelection
            Button {
                onAskLife(queryText)
            } label: {
                HStack(spacing: Metrics.Spacing.s) {
                    Glyph(.sparkle, size: 14)
                        .foregroundStyle(Palette.fg)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        Text("Ask Life")
                            .font(isAskHighlighted ? .lineStrong : .line)
                            .foregroundStyle(Palette.fg)
                            .accessibleLineLimit()
                        Text(queryText)
                            .font(.meta)
                            .foregroundStyle(Palette.muted)
                            .accessibleLineLimit()
                    }
                }
                .padding(.horizontal, Metrics.Spacing.m)
                .padding(.vertical, Metrics.Spacing.xs)
                .frame(maxWidth: .infinity, minHeight: Metrics.toast, alignment: .leading)
                .background(
                    isAskHighlighted ? Palette.tint : Color.clear, in: .rect(cornerRadius: Metrics.Radius.block)
                )
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .accessibilityAddTraits(isAskHighlighted ? .isSelected : [])
            .accessibilityIdentifier("settings.search.askLife")
            .id(askSelection)
        }
    }

    private func activateSelectedSearchRow(isRepeat: Bool) {
        switch search.submit(in: matchIDs, isRepeat: isRepeat) {
        case .ignore, .selectAskLife:
            return
        case .open(let target):
            guard let item = searchMatches.first(where: { $0.target == target }) else { return }
            onSelectSearchResult(item)
        case .sendAskLife:
            onAskLife(search.trimmedQuery)
        }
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
