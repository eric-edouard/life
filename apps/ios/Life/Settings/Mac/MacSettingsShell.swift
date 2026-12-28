import CaptureTypes
import LifeActions
import LifeNavigation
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
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @AppStorage(SettingsRepairs.key) private var repairs = SettingsRepairs()

    @State private var isFloatingColumnOpen = false
    @State private var overviewHasOpenOverlay = false
    @State private var closeOverlayTrigger = 0

    private static var floatingColumnWidth: CGFloat { 240 }
    private static var floatingInset: CGFloat { Metrics.Spacing.s }
    private static var titlebarClearance: CGFloat { 56 }
    /// Clears `MacTitlebarZoom.stripHeight` (52 pt) when not full-screen so title-bar double-click never catches rows.
    private var columnTopInset: CGFloat { isFullScreen ? Metrics.Spacing.m : Self.titlebarClearance }

    private var tab: AppTab { door.selectedTab }
    private var path: [OutsideThreadDoor.Shown] { door.path(of: tab) }

    private var suffixPaths: [SettingsPath] {
        guard path.count > settingsIndex + 1 else { return [] }
        return path.dropFirst(settingsIndex + 1).compactMap { shown in
            if case .settingsPage(let settingsPath) = shown.what { settingsPath } else { nil }
        }
    }

    private var selectedRow: SettingsColumnRow {
        SettingsColumnRow.selectedRow(for: suffixPaths)
    }

    private var showsUpdateNotice: Bool {
        hostUpdates.hasComputerUpdateAvailable || hostUpdates.isInProgress || hostUpdates.needsRecoveryAttention
            || hostUpdates.needsPhoneUpdate
    }

    private var isInFront: Bool {
        scenePhase == .active && door.modals.isEmpty && door.settingsHomeIndex == settingsIndex
    }

    var body: some View {
        let needs = SettingsNeeds.now(
            life: life, capture: capture, onboarding: onboarding, reminders: reminders)
        let fixes = life.isOutOfReach ? [] : SettingsAlert.unsaid(cards.fixes, by: needs.all)
        let hasPushed = path.count > settingsIndex + 1
        let topID = hasPushed ? path.last?.id : nil

        ZStack(alignment: .leading) {
            HStack(spacing: Metrics.Spacing.zero) {
                if !layout.isSettingsColumnFloating {
                    SettingsColumn(
                        selectedRow: selectedRow,
                        markedArea: needs.marked,
                        needs: needs,
                        fixes: fixes,
                        showsUpdateNotice: showsUpdateNotice,
                        topInset: columnTopInset,
                        onSelect: selectRow,
                        onOpenPath: openColumnPath
                    )
                    .frame(width: layout.settingsColumnWidth)
                    .background(Palette.bg)
                }

                SettingsPane(
                    hasPushedPages: hasPushed,
                    topPageID: topID,
                    isColumnFloating: layout.isSettingsColumnFloating,
                    isFloatingColumnOpen: isFloatingColumnOpen,
                    closeOverlayTrigger: closeOverlayTrigger,
                    onOpenFloatingColumn: openFloatingColumn,
                    onOverlayStateChanged: { overviewHasOpenOverlay = $0 },
                    onEscape: handleEscape,
                    onOpenDestination: { door.openSettingsFromOverview($0) },
                    stack: { stack(settingsIndex + 1) }
                )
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
                    markedArea: needs.marked,
                    needs: needs,
                    fixes: fixes,
                    showsUpdateNotice: showsUpdateNotice,
                    topInset: Metrics.Spacing.m,
                    onSelect: { row in
                        closeFloatingColumn()
                        selectRow(row)
                    },
                    onOpenPath: { target in
                        closeFloatingColumn()
                        openColumnPath(target)
                    }
                )
                .frame(width: Self.floatingColumnWidth)
                .glassEffect(.regular, in: .rect(cornerRadius: Metrics.Radius.sheet))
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
            registerEscape(handleEscape)
            door.resolvePendingSettingsPlace(in: settingsRead.value)
        }
        .onChange(of: layout.isSettingsColumnFloating) { _, floating in
            if !floating { isFloatingColumnOpen = false }
        }
        .onChange(of: door.pendingSettingsPlace) { _, _ in
            door.resolvePendingSettingsPlace(in: settingsRead.value)
        }
        .onChange(of: settingsRead.value != nil) { _, hasValue in
            if hasValue { door.resolvePendingSettingsPlace(in: settingsRead.value) }
        }
        .onChange(of: isInFront) { _, back in
            if back { backInFront() }
        }
        .task {
            await refreshOnOpen()
        }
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
        isFloatingColumnOpen = false
    }

    /// Single owner of Escape order inside Settings:
    /// 1. Floating column -> 2. Overview panel/Activity -> 3. One page back (or back to Overview) -> 4. Leave Settings.
    private func handleEscape() {
        if isFloatingColumnOpen {
            closeFloatingColumn()
            return
        }
        let hasPushed = path.count > settingsIndex + 1
        if !hasPushed && overviewHasOpenOverlay {
            closeOverlayTrigger += 1
            return
        }
        door.resignFirstResponderForSettings()
        if hasPushed {
            door.keepPages(path.count - 1, in: tab)
        } else {
            door.keepPages(settingsIndex, in: tab)
        }
    }

    private func refreshOnOpen() async {
        async let settings: Void = life.refreshSettings()
        async let integrations: Void = life.refreshIntegrations()
        async let agents: Void = life.refreshRegisteredAgents()
        await onboarding?.permissions.refresh()
        _ = await (settings, integrations, agents)
        door.resolvePendingSettingsPlace(in: settingsRead.value)
        forgetSolved()
    }

    private func refreshOnReturn() async {
        async let settings: Void = life.refreshSettings()
        async let integrations: Void = life.refreshIntegrations()
        await onboarding?.permissions.refresh()
        _ = await (settings, integrations)
        forgetSolved()
    }

    private func forgetSolved() {
        let needs = SettingsNeeds.now(
            life: life, capture: capture, onboarding: onboarding, reminders: SettingsReminders())
        let isPendantHere = if case .ready = capture.status.connection { true } else { false }
        let now = SolvedNow(
            isOffline: life.isOffline, isOutOfReach: life.isOutOfReach, view: settingsRead.value,
            integrations: integrationsRead.value,
            setup: SetupProgress.now(
                in: settingsRead.value, phone: onboarding?.setupFacts ?? [:], alerts: needs.alerts),
            hasPendantRoom: isPendantHere && capture.status.storage != nil && !capture.isPendantFull)
        reminders.forgetSolved(now.isSolved)
        repairs.settle(now: .now, now.standing)
    }
}
