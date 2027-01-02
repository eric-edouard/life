import LifeTransport
import LifeUI
import SwiftUI

/// Review step of Vault Sync: grouped decisions (conflicts and numbered duplicates), bulk + per-row To copy, folded
/// The same on both, Won't copy, Recovery key, and Compare again. Two columns on wide Mac panes.
struct VaultSyncReviewView: View {
    let rows: [VaultSync.Row]
    let receipts: [UUID: String]
    let keyVersion: String?
    let hasRememberedKey: Bool
    let isBusy: Bool
    let isAllSame: Bool
    let isMac: Bool
    let bulkCopyTick: Bool
    let statusText: String?
    let isStatusFlagged: Bool
    let onCopyAll: () -> Void
    let onAction: (VaultSync.Action, VaultSync.Row) -> Void
    let onOpenKey: () -> Void
    let onCompareAgain: () -> Void

    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isSameExpanded = false

    private var conflictRows: [VaultSync.Row] { rows.filter { $0.state == .conflict } }

    /// Duplicates grouped by `itemID`, preserving order of first appearance.
    private var duplicateGroups: [(itemID: String, rows: [VaultSync.Row])] {
        var order: [String] = []
        var grouped: [String: [VaultSync.Row]] = [:]
        for row in rows where row.state == .duplicate || row.state == .duplicateMatch {
            if grouped[row.itemID] == nil { order.append(row.itemID) }
            grouped[row.itemID, default: []].append(row)
        }
        return order.compactMap { id in grouped[id].map { (id, $0) } }
    }

    private var toCopyRows: [VaultSync.Row] { rows.filter(\.isNew) }
    private var sameRows: [VaultSync.Row] { rows.filter { $0.state == .synced } }
    private var expiredRows: [VaultSync.Row] { rows.filter { $0.state == .expired } }

    private var pendingDecisionCount: Int {
        let pendingConflicts = conflictRows.filter { receipts[$0.id] == nil }.count
        let pendingDuplicates = duplicateGroups.filter { group in
            group.rows.contains { $0.state == .duplicate && receipts[$0.id] == nil }
        }.count
        return pendingConflicts + pendingDuplicates
    }

    private var pendingCopyCount: Int {
        toCopyRows.filter { receipts[$0.id] == nil }.count
    }

    private var copyTitle: String {
        if pendingCopyCount > 0 { return "Copy \(VaultCopy.plural(pendingCopyCount, "new item"))" }
        return toCopyRows.allSatisfy { receipts[$0.id] == "Copied" } ? "Copied" : "No items to copy"
    }

    private var heading: String {
        if pendingDecisionCount > 0 {
            let verb = pendingDecisionCount == 1 ? "needs" : "need"
            return "\(VaultCopy.plural(pendingDecisionCount, "item")) \(verb) your decision"
        }
        if pendingCopyCount > 0 {
            return "\(pendingCopyCount) to copy"
        }
        return isAllSame ? "Everything is the same" : "Compare again to see changes"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(heading)
                .font(.settingsFigure)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)

            if isMac {
                settingsColumns(firstGap: Metrics.Spacing.xl) {
                    primaryColumn
                } second: {
                    secondaryColumn(isFirst: true)
                }
            } else {
                primaryColumn
                secondaryColumn(isFirst: false)
            }
        }
    }

    // MARK: Column 1 (Decisions + To copy)

    @ViewBuilder private var primaryColumn: some View {
        if !conflictRows.isEmpty || !duplicateGroups.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(conflictRows) { row in
                    conflictCard(row)
                }
                ForEach(duplicateGroups, id: \.itemID) { group in
                    duplicateCard(group.itemID, copies: group.rows)
                }
            }
        }

        if !toCopyRows.isEmpty {
            SettingsGroupTitle(title: "To copy", isFirst: conflictRows.isEmpty && duplicateGroups.isEmpty)
            Button {
                onCopyAll()
            } label: {
                HStack(spacing: Metrics.Spacing.s) {
                    if bulkCopyTick && pendingCopyCount == 0 {
                        Glyph(.tick, size: 16).foregroundStyle(Palette.ok)
                            .appears(Motion.arrives)
                    }
                    Text(copyTitle)
                }
            }
            .buttonStyle(.pill(.filled, isBusy: isBusy, busyStatus: isBusy ? "Copying" : nil))
            .disabled(pendingCopyCount == 0 || isBusy)
            .stands(as: "vault.sync.primary")

            VaultStatusLine(
                text: statusText ?? "Copies both ways. Items that differ stay as they are.",
                isFlagged: isStatusFlagged
            )

            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                ForEach(toCopyRows) { row in
                    toCopyRow(row)
                }
            }
        } else if let statusText {
            VaultStatusLine(text: statusText, isFlagged: isStatusFlagged)
        }
    }

    // MARK: Column 2 (Same, Won't copy, Key, Compare again)

    @ViewBuilder private func secondaryColumn(isFirst: Bool) -> some View {
        if !sameRows.isEmpty || (conflictRows.isEmpty && duplicateGroups.isEmpty && toCopyRows.isEmpty) {
            SettingsGroupTitle(title: "The same on both", isFirst: isFirst)
            sameGroup
        }

        if !expiredRows.isEmpty {
            SettingsGroupTitle(title: "Won’t copy")
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                ForEach(expiredRows) { row in
                    expiredRow(row)
                }
            }
        }

        SettingsGroupTitle(title: "Key")
        let keyDetail: String =
            if keyVersion == "v1" {
                "An older kind. Change it when you can"
            } else if hasRememberedKey {
                "Remembered on this \(DestinationCopy.device)"
            } else {
                "Not remembered here"
            }
        VaultRowButton(
            title: "Recovery key",
            detail: keyDetail,
            leading: { VaultIconTile(mark: .key) },
            zooming: { _ in onOpenKey() }
        )

        Button("Compare again", action: onCompareAgain)
            .buttonStyle(.pill(.quiet, size: .row, isBusy: isBusy, busyStatus: isBusy ? "Comparing" : nil))
            .disabled(isBusy)
            .padding(.top, Metrics.Spacing.m)
    }

    // MARK: Cards & rows

    private func conflictCard(_ row: VaultSync.Row) -> some View {
        let receipt = receipts[row.id]
        return VaultHeldRow(holdsHeight: receipt != nil) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(verbatim: row.name).font(.rowTitle).foregroundStyle(Palette.fg)
                Text(
                    receipt == nil
                        ? "\(row.detail). The two copies differ. Life can’t tell which is newer."
                        : row.detail
                )
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)

                if let receipt {
                    Text(receipt)
                        .font(.lineStrong)
                        .foregroundStyle(Palette.ok)
                        .appears(Motion.replaces)
                } else {
                    VStack(spacing: Metrics.Spacing.s) {
                        Button("Keep this \(DestinationCopy.device)’s copy") {
                            confirmReplaceComputer(row)
                        }
                        .buttonStyle(.pill(.quiet, size: .row))
                        .disabled(isBusy)

                        Button("Keep the computer’s copy") {
                            confirmReplaceLocal(row)
                        }
                        .buttonStyle(.pill(.quiet, size: .row))
                        .disabled(isBusy)
                    }
                    .padding(.top, Metrics.Spacing.xs)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Metrics.Spacing.l)
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.block, style: .continuous))
        }
        .stands(as: "vault.sync.row.\(row.itemID)")
    }

    private func duplicateCard(_ itemID: String, copies: [VaultSync.Row]) -> some View {
        let lead = copies.first
        let matchNumbers = copies.enumerated().compactMap { idx, copy in
            copy.state == .duplicateMatch ? idx + 1 : nil
        }
        let matchNote: String =
            if let firstMatch = matchNumbers.first {
                " Copy \(firstMatch) is the same as this \(DestinationCopy.device)’s."
            } else {
                ""
            }
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if let lead {
                Text(verbatim: lead.name).font(.rowTitle).foregroundStyle(Palette.fg)
                Text(
                    "\(lead.detail). Your computer has \(VaultCopy.plural(copies.count, "copy", "copies")).\(matchNote)"
                )
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array(copies.enumerated()), id: \.element.id) { index, copy in
                let copyNumber = index + 1
                let receipt = receipts[copy.id]
                if let receipt {
                    Text("Copy \(copyNumber): \(receipt)")
                        .font(.lineStrong)
                        .foregroundStyle(Palette.ok)
                        .appears(Motion.replaces)
                } else if copy.state == .duplicate {
                    VStack(spacing: Metrics.Spacing.s) {
                        Button("Use copy \(copyNumber)") {
                            confirmReplaceLocal(copy)
                        }
                        .buttonStyle(.pill(.quiet, size: .row))
                        .disabled(isBusy)

                        Button("Delete copy \(copyNumber)") {
                            confirmDeleteComputer(copy)
                        }
                        .buttonStyle(.pill(.quiet, size: .row))
                        .disabled(isBusy)
                    }
                    .padding(.top, Metrics.Spacing.xs)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.l)
        .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.block, style: .continuous))
        .stands(as: "vault.sync.row.\(itemID)")
    }

    private func toCopyRow(_ row: VaultSync.Row) -> some View {
        let receipt = receipts[row.id]
        let isComputerCopy = row.state == .computer
        let detailText =
            receipt ?? (isComputerCopy ? "Only on your computer" : "Only on this \(DestinationCopy.device)")
        return VaultHeldRow(holdsHeight: receipt != nil) {
            let layout =
                dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
                : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
            layout {
                HStack(spacing: Metrics.Spacing.m) {
                    rowTile(row)
                    SettingsRowWords(
                        title: row.name,
                        detail: detailText,
                        isFlagged: false,
                        detailColor: receipt != nil ? Palette.ok : nil
                    )
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if receipt == nil {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Button("Copy") {
                            onAction(isComputerCopy ? .download(row.id) : .upload(row.id), row)
                        }
                        .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                        .disabled(isBusy)
                        .accessibilityLabel("Copy \(row.name)")

                        if isComputerCopy {
                            moreMenu(for: row)
                        }
                    }
                }
            }
            .padding(.vertical, Metrics.Spacing.s)
        }
        .stands(as: "vault.sync.row.\(row.itemID)")
    }

    private var sameGroup: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            Button {
                withAnimation(reduceMotion ? nil : Motion.rise) {
                    isSameExpanded.toggle()
                }
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    VaultIconTile(mark: .tick)
                    SettingsRowWords(
                        title: VaultCopy.plural(sameRows.count, "item"),
                        detail: sameRows.isEmpty ? "None yet" : (isSameExpanded ? "Tap to fold" : "Tap to see them"),
                        isFlagged: false
                    )
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if !sameRows.isEmpty {
                        Glyph(.fold, size: 16)
                            .foregroundStyle(Palette.faint)
                            .rotationEffect(.degrees(isSameExpanded ? 0 : 180))
                    }
                }
                .padding(.vertical, Metrics.Spacing.s)
                .frame(minHeight: Metrics.Settings.row)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(sameRows.isEmpty)

            if isSameExpanded {
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    ForEach(sameRows) { row in
                        sameItemRow(row)
                    }
                }
                .appears(Motion.appears)
            }
        }
    }

    private func sameItemRow(_ row: VaultSync.Row) -> some View {
        let receipt = receipts[row.id]
        return VaultHeldRow(holdsHeight: receipt != nil) {
            HStack(spacing: Metrics.Spacing.m) {
                rowTile(row)
                SettingsRowWords(
                    title: row.name,
                    detail: receipt ?? row.detail,
                    isFlagged: false,
                    detailColor: receipt != nil ? Palette.ok : nil
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                if receipt == nil {
                    moreMenu(for: row)
                }
            }
            .padding(.vertical, Metrics.Spacing.s)
        }
        .stands(as: "vault.sync.row.\(row.itemID)")
    }

    private func expiredRow(_ row: VaultSync.Row) -> some View {
        let receipt = receipts[row.id]
        return VaultHeldRow(holdsHeight: receipt != nil) {
            HStack(spacing: Metrics.Spacing.m) {
                VaultIconTile(mark: .card)
                SettingsRowWords(
                    title: row.name,
                    detail: receipt ?? "Expired. Add it again with its new date in Payment cards.",
                    isFlagged: false,
                    detailColor: receipt != nil ? Palette.ok : nil
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                if receipt == nil {
                    moreMenu(for: row)
                }
            }
            .padding(.vertical, Metrics.Spacing.s)
        }
        .stands(as: "vault.sync.row.\(row.itemID)")
    }

    @ViewBuilder private func rowTile(_ row: VaultSync.Row) -> some View {
        if row.kind == .card {
            VaultIconTile(mark: .card)
        } else {
            VaultLetterTile(site: row.name)
        }
    }

    private func moreMenu(for row: VaultSync.Row) -> some View {
        Menu {
            Button("Delete the computer’s copy", role: .destructive) {
                confirmDeleteComputer(row)
            }
        } label: {
            Glyph(.more, size: 18)
                .foregroundStyle(Palette.muted)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .disabled(isBusy)
        .accessibilityLabel("More for \(row.name)")
    }

    // MARK: Confirms

    private func confirmReplaceComputer(_ row: VaultSync.Row) {
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Replace the copy on your computer?",
                    message: row.name,
                    action: "Replace",
                    isDestructive: true
                ) { onAction(.upload(row.id), row) }
            ),
            zoom: .system
        )
    }

    private func confirmReplaceLocal(_ row: VaultSync.Row) {
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Replace the copy on this \(DestinationCopy.device)?",
                    message: row.name,
                    action: "Replace",
                    isDestructive: true
                ) { onAction(.download(row.id), row) }
            ),
            zoom: .system
        )
    }

    private func confirmDeleteComputer(_ row: VaultSync.Row) {
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Delete the copy on your computer?",
                    message: "\(row.name). What’s saved on your devices stays.",
                    action: "Delete",
                    isDestructive: true
                ) { onAction(.delete(row.id), row) }
            ),
            zoom: .system
        )
    }
}
