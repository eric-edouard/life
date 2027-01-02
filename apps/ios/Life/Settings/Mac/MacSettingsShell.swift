import CaptureTypes
import LifeActions
import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// One Settings on the Mac: docked column + resizable edge + full-height pane (or a floating glass column below
/// 1100 as a `ZStack` child inside this opaque cover), owning Escape order and rehoming `SettingsHome`'s refreshes,
/// `forgetSolved()`, `FixRows`, and `.notesOpening(.settings)`.
struct MacSettingsShell<StackView: View>: View {
    let settingsIndex: Int
    let layout: MacColumnLayout.Result
    @Binding var savedColumnWidth: Double
    let isFullScreen: Bool
    let stack: (Int) -> StackView
    let registerEscape: ((@escaping () -> Void) -> Void)

    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ReadStore<IntegrationList>.self) private var integrationsRead
    @Environment(ThreadRequests.self) private var cards
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeThread.self) private var thread: LifeThread?
    @Environment(Toasts.self) private var toasts
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @AppStorage(SettingsRepairs.key) private var repairs = SettingsRepairs()

    @State private var isFloatingColumnOpen = false
    @State private var overviewHasOpenOverlay = false
    @State private var closeOverlayTrigger = 0
    @State private var escapeDedup = SettingsEscapeDeduplicator()
    @State private var search = SettingsSearchSelection<SettingsFind.Target>()
    @State private var hasRefusedSend = false
    /// The last read Life had answered as he followed a link here.
    @State private var answeredBefore: Date?

    private static var floatingColumnWidth: CGFloat { 240 }
    private static var floatingInset: CGFloat { Metrics.Spacing.s }
    private static var titlebarClearance: CGFloat { 56 }
    /// Clears `MacTitlebarZoom.stripHeight` (52 pt) when not full-screen so title-bar double-click never catches rows.
    private var columnTopInset: CGFloat { isFullScreen ? Metrics.Spacing.m : Self.titlebarClearance }

    private var tab: AppTab { door.selectedTab }
    private var path: [OutsideThreadDoor.Shown] { door.path(of: tab) }
    private var currentSettingsIndex: Int { door.settingsHomeIndex ?? settingsIndex }

    private var suffixPaths: [SettingsPath] {
        guard path.count > currentSettingsIndex + 1 else { return [] }
        return path.dropFirst(currentSettingsIndex + 1).compactMap { shown in
            if case .settings(.page(let settingsPath)) = shown.what { settingsPath } else { nil }
        }
    }

    private var selectedRow: SettingsColumnRow {
        SettingsColumnRow.selectedRow(for: suffixPaths)
    }

    private var activeAsk: SettingsAsk {
        suffixPaths.last?.ask ?? .home
    }

    private var searchMatches: [SettingsFind] {
        guard search.isActive else { return [] }
        return SettingsFind.matches(
            search.trimmedQuery, in: settingsRead.value, pendantState: onboarding?.pendantState)
    }

    private var showsOutOfReachCard: Bool {
        life.isOutOfReach && !hostUpdates.isUpdatingComputer
    }

    private var updateNoticeTitle: String? {
        SettingsUpdateCard.noticeTitle(for: hostUpdates)
    }

    private var isUpdateFlagged: Bool {
        !hostUpdates.isInProgress
    }

    private var isInFront: Bool {
        scenePhase == .active && door.modals.isEmpty && door.settingsHomeIndex == currentSettingsIndex
    }

    var body: some View {
        let needs = SettingsNeeds.now(
            life: life, capture: capture, onboarding: onboarding, reminders: reminders)
        let fixes = life.isOutOfReach ? [] : SettingsAlert.unsaid(cards.fixes, by: needs.all)
        let pushedCount = max(0, path.count - (currentSettingsIndex + 1))
        let areaID = pushedCount > 0 ? path[currentSettingsIndex + 1].id : nil

        ZStack(alignment: .leading) {
            HStack(spacing: Metrics.Spacing.zero) {
                if !layout.isSettingsColumnFloating {
                    SettingsColumn(
                        selectedRow: selectedRow,
                        markedAreas: needs.markedAreas,
                        needs: needs,
                        fixes: fixes,
                        updateNoticeTitle: updateNoticeTitle,
                        isUpdateFlagged: isUpdateFlagged,
                        topInset: columnTopInset,
                        search: $search,
                        searchMatches: searchMatches,
                        onSelect: selectRow,
                        onOpenPath: openColumnPath,
                        onSelectSearchResult: openSearchResult,
                        onAskLife: { askLifeFromSearch($0, fromFloatingColumn: false) },
                        onEscape: { handleEscape(source: .searchField) }
                    )
                    .frame(width: layout.settingsColumnWidth)
                    .background(Palette.bg)
                }

                SettingsPane(
                    pushedCount: pushedCount,
                    areaPageID: areaID,
                    isColumnFloating: layout.isSettingsColumnFloating,
                    isFloatingColumnOpen: isFloatingColumnOpen,
                    closeOverlayTrigger: closeOverlayTrigger,
                    onOpenFloatingColumn: openFloatingColumn,
                    onOverlayStateChanged: { overviewHasOpenOverlay = $0 },
                    onEscape: { handleEscape(source: .webView) },
                    onOpenDestination: { door.openSettingsFromOverview($0) },
                    stack: { stack(currentSettingsIndex + 1) }
                )
                .environment(\.macSettingsPaneWidth, layout.settingsPaneWidth)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }

            if !layout.isSettingsColumnFloating {
                columnResizeEdge
            }

            if layout.isSettingsColumnFloating && isFloatingColumnOpen {
                Palette.bg.opacity(Metrics.Opacity.pageDim)
                    .ignoresSafeArea()
                    .contentShape(.rect)
                    .onTapGesture { closeFloatingColumn() }
                    .transition(.opacity)

                SettingsColumn(
                    selectedRow: selectedRow,
                    markedAreas: needs.markedAreas,
                    needs: needs,
                    fixes: fixes,
                    updateNoticeTitle: updateNoticeTitle,
                    isUpdateFlagged: isUpdateFlagged,
                    topInset: Metrics.Spacing.m,
                    search: $search,
                    searchMatches: searchMatches,
                    onSelect: { row in
                        closeFloatingColumn()
                        selectRow(row)
                    },
                    onOpenPath: { target in
                        closeFloatingColumn()
                        openColumnPath(target)
                    },
                    onSelectSearchResult: { item in
                        closeFloatingColumn()
                        openSearchResult(item)
                    },
                    onAskLife: { words in
                        askLifeFromSearch(words, fromFloatingColumn: true)
                    },
                    onEscape: { handleEscape(source: .searchField) }
                )
                .frame(width: Self.floatingColumnWidth)
                .glassEffect(.bar, in: .rect(cornerRadius: Metrics.Radius.sheet))
                .padding(Self.floatingInset)
                .transition(reduceMotion ? .opacity : .move(edge: .leading).combined(with: .opacity))
            }
        }
        .coordinateSpace(name: "macSettings")
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.bg)
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .easeInOut(duration: 0.3), value: isFloatingColumnOpen)
        .notesOpening(.settings)
        .onAppear {
            registerEscape { handleEscape(source: .shortcut) }
            followLink()
        }
        .onDisappear {
            // A link opens Settings again in this one's place: its own place stays.
            if door.settingsHomeIndex == nil { door.pendingSettingsPlace = nil }
        }
        .onChange(of: layout.isSettingsColumnFloating) { _, floating in
            if !floating {
                isFloatingColumnOpen = false
            } else if !hasRefusedSend {
                search.clearIfActive()
            }
        }
        .onChange(of: search.query) { _, _ in
            hasRefusedSend = false
        }
        .onChange(of: door.pendingSettingsPlace) {
            followLink()
            if door.pendingSettingsPlace != nil { backInFront() }
        }
        .onChange(of: settingsRead.confirmedAt()) { resolveLink() }
        // He went somewhere else first: a late read never takes him away from it.
        .onChange(of: door.settingsLinkStand(pagesOver: pushedCount)) { was, stand in
            if stand == .left { door.pendingSettingsPlace = nil } else if was == .reconnecting { resolveLink() }
        }
        .onChange(of: isInFront) { _, back in
            if back { backInFront() }
        }
        .task {
            await refreshOnOpen()
        }
    }

    private func followLink() {
        answeredBefore = settingsRead.confirmedAt()
        resolveLink()
    }

    private func resolveLink() {
        // Never under "Try again": it opens once that sheet is gone.
        let pagesOver = door.path(of: tab).count - currentSettingsIndex - 1
        guard door.settingsLinkStand(pagesOver: max(0, pagesOver)) != .reconnecting else { return }
        let isFresh = settingsRead.confirmedAt() != answeredBefore
        if !door.resolvePendingSettingsPlace(in: settingsRead.value, isFresh: isFresh) { toasts.saySettingIsNowhere() }
    }

    private func backInFront() {
        Task { await refreshOnReturn() }
    }

    private var columnResizeEdge: some View {
        ColumnResizeEdge(
            label: "Resize settings list",
            accessibilityValue: "\(Int(layout.settingsColumnWidth.rounded())) points",
            currentWidth: layout.settingsColumnWidth,
            coordinateSpace: "macSettings",
            onDragStart: {},
            onDragChanged: { raw in
                savedColumnWidth = min(layout.settingsColumnMaxFit, MacColumnLayout.clampSettingsColumn(raw))
            },
            onDragEnded: { raw in
                savedColumnWidth = min(layout.settingsColumnMaxFit, MacColumnLayout.clampSettingsColumn(raw))
            },
            onDragCancelled: {},
            onReset: {
                Motion.animate(Motion.rise) {
                    savedColumnWidth = MacColumnLayout.settingsColumnDefault
                }
            },
            onAdjust: { delta in
                Motion.animate(Motion.rise) {
                    savedColumnWidth = min(
                        layout.settingsColumnMaxFit,
                        MacColumnLayout.clampSettingsColumn(layout.settingsColumnWidth + delta))
                }
            }
        )
        .padding(.leading, max(0, layout.settingsColumnWidth - ColumnResizeEdge.hitWidth / 2))
    }

    private func selectRow(_ row: SettingsColumnRow) {
        Motion.animate(Motion.rise) {
            door.openSettingsFromColumn(row.path)
        }
    }

    private func openColumnPath(_ target: SettingsPath) {
        Motion.animate(Motion.rise) {
            door.openSettingsFromColumn(target)
        }
    }

    private func openFloatingColumn() {
        door.resignFirstResponderForSettings()
        isFloatingColumnOpen = true
    }

    private func closeFloatingColumn() {
        if !hasRefusedSend {
            search.clearIfActive()
        }
        isFloatingColumnOpen = false
    }

    private func openSearchResult(_ item: SettingsFind) {
        hasRefusedSend = false
        search.clearIfActive()
        Motion.animate(Motion.rise) {
            door.openSettingsSearchResult(item, in: settingsRead.value)
        }
    }

    private func askLifeFromSearch(_ words: String, fromFloatingColumn: Bool) {
        guard SettingsAskSend.send(words, input: .typed, ask: activeAsk, thread: thread, door: door) else {
            hasRefusedSend = true
            return
        }
        hasRefusedSend = false
        search.clearIfActive()
        if fromFloatingColumn { isFloatingColumnOpen = false }
    }

    /// Single owner of Escape order inside Settings:
    /// 1. Clear search -> 2. Floating column -> 3. Overview panel/Activity (skipped when covered by out-of-reach card)
    /// -> 4. One page back (or back to Overview) -> 5. Leave Settings.
    /// Reads `door.settingsHomeIndex` live (never stale after `replace`) and deduplicates cross-source double delivery.
    private func handleEscape(source: SettingsEscapeDeduplicator.Source) {
        guard escapeDedup.shouldHandle(source: source, at: ProcessInfo.processInfo.systemUptime) else { return }
        guard let currentIndex = door.settingsHomeIndex else { return }
        let currentPath = door.path(of: tab)
        let hasPushed = currentPath.count > currentIndex + 1
        switch SettingsEscapeAction.next(
            hasSearchText: !search.query.isEmpty,
            isFloatingColumnOpen: isFloatingColumnOpen,
            hasPushedPages: hasPushed,
            showsOutOfReachCard: showsOutOfReachCard,
            overviewHasOpenOverlay: overviewHasOpenOverlay
        ) {
        case .clearSearch:
            search.clearIfActive()
            door.resignFirstResponderForSettings()
        case .closeFloatingColumn:
            closeFloatingColumn()
        case .closeOverviewOverlay:
            closeOverlayTrigger += 1
        case .popPage:
            door.resignFirstResponderForSettings()
            door.keepPages(currentPath.count - 1, in: tab)
        case .leaveSettings:
            door.resignFirstResponderForSettings()
            door.keepPages(currentIndex, in: tab)
        }
    }

    private func refreshOnOpen() async {
        await SettingsHomeRefresh.refreshOnOpen(life: life, onboarding: onboarding)
        forgetSolved()
    }

    private func refreshOnReturn() async {
        await SettingsHomeRefresh.refreshOnReturn(life: life, onboarding: onboarding)
        forgetSolved()
    }

    private func forgetSolved() {
        SettingsHomeRefresh.forgetSolved(
            life: life, settings: settingsRead.value, integrations: integrationsRead.value,
            capture: capture, onboarding: onboarding, reminders: &reminders, repairs: &repairs)
    }
}
