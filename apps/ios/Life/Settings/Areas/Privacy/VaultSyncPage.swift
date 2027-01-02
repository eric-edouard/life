import LifeActions
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// The Sync sheet presented over onboarding's `DayLoginsPage`.
struct VaultSyncSheet: View {
    let close: () -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isPendingUnconfirmed = false
    @State private var forceClose = 0

    var body: some View {
        VaultSyncFlow(
            isMac: !PhoneServices.keepsPaymentCards,
            isSheet: true,
            isPendingUnconfirmed: $isPendingUnconfirmed,
            forceCloseTrigger: forceClose
        )
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheetScroll { SheetHeader(title: "Sync", close: attemptClose) }
        .fittedSheet()
    }

    private func attemptClose() {
        guard isPendingUnconfirmed else {
            close()
            return
        }
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Leave without checking?",
                    message: "Both keys disappear from this screen. Keep the two you saved.",
                    action: "Leave",
                    isDestructive: true
                ) {
                    forceClose += 1
                    close()
                }
            ),
            zoom: .system
        )
    }
}

/// Guided one-step-at-a-time Vault Sync page in Settings (`VaultPart.sync`).
struct VaultSyncPage: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dismiss) private var dismiss
    @State private var isPendingUnconfirmed = false
    @State private var isReviewStep = false
    @State private var forceClose = 0

    private var isMac: Bool { !PhoneServices.keepsPaymentCards }

    var body: some View {
        SettingsPageScaffold(
            title: "Sync",
            question: "Copies for your other devices, locked with a key only you have.",
            ask: .security,
            isWide: isMac && isReviewStep
        ) {
            VaultSyncFlow(
                isMac: isMac,
                isSheet: false,
                isPendingUnconfirmed: $isPendingUnconfirmed,
                isReviewStep: $isReviewStep,
                forceCloseTrigger: forceClose
            )
        }
        .interceptingBack(isPendingUnconfirmed) {
            confirmLeavePending()
        }
    }

    private func confirmLeavePending() {
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Leave without checking?",
                    message: "Both keys disappear from this screen. Keep the two you saved.",
                    action: "Leave",
                    isDestructive: true
                ) {
                    forceClose += 1
                    dismiss()
                }
            ),
            zoom: .system
        )
    }
}

/// Guided Sync flow shared by `VaultSyncPage` and `VaultSyncSheet`.
struct VaultSyncFlow: View {
    enum Step: Equatable, Hashable {
        case start
        case saveKey
        case typeKey
        case open
        case openKey
        case lost
        case stopped(hadExisting: Bool)
        case review
        case recoveryKey
        case changeKey
        case erase
        case pending
    }

    let isMac: Bool
    let isSheet: Bool
    @Binding var isPendingUnconfirmed: Bool
    var isReviewStep: Binding<Bool> = .constant(false)
    let forceCloseTrigger: Int

    @Environment(VaultSummary.self) private var summary
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var sync = VaultSync(deviceName: DestinationCopy.device)
    @State private var method = InlineFaceID.Method.passcode
    @State private var entry = ""
    @State private var isTypingFirstKey = false
    @State private var useManualKey = false
    @State private var showLostStep = false
    @State private var showRecoveryKeyStep = false
    @State private var stoppedReason: Bool? = nil  // false = first key, true = change/erase
    @State private var isGoingBack = false
    @State private var noticeLine: String?
    /// Snapshot of rows kept stable across actions until the next Compare or visit.
    @State private var displayedRows: [VaultSync.Row] = []
    @State private var rowReceipts: [UUID: String] = [:]
    @State private var bulkCopyTick = false
    @AccessibilityFocusState private var isStepTitleFocused: Bool

    private var step: Step {
        if sync.pendingResolution != nil { return .pending }
        if sync.isRotating { return .changeKey }
        if sync.isResetting { return .erase }
        if let hadExisting = stoppedReason { return .stopped(hadExisting: hadExisting) }
        if sync.needsKey {
            if sync.recovery != nil { return isTypingFirstKey ? .typeKey : .saveKey }
            if showLostStep { return .lost }
            return ((sync.hasRememberedKey || sync.hasCloudKey) && !useManualKey) ? .open : .openKey
        }
        if sync.rows != nil {
            return showRecoveryKeyStep ? .recoveryKey : .review
        }
        return .start
    }

    private var showsDevicePicture: Bool {
        switch step {
        case .saveKey, .changeKey, .erase, .pending: false
        default: true
        }
    }

    private var isAllSame: Bool {
        guard step == .review else { return false }
        let unresolvedDecisions = displayedRows.contains {
            ($0.state == .conflict || $0.state == .duplicate) && rowReceipts[$0.id] == nil
        }
        let unresolvedCopies = displayedRows.contains { $0.isNew && rowReceipts[$0.id] == nil }
        return !unresolvedDecisions && !unresolvedCopies
    }

    private var lineProgress: CGFloat {
        if sync.busy { return 0.5 }
        switch step {
        case .review: return isAllSame ? 1.0 : 0.5
        case .recoveryKey: return 0.5
        default: return 0
        }
    }

    private var stepTransition: AnyTransition {
        if reduceMotion { return Motion.fade }
        let enterOffset: CGFloat = isGoingBack ? -24 : 24
        let exitOffset: CGFloat = isGoingBack ? 24 : -24
        return .asymmetric(
            insertion: .opacity.combined(with: .offset(x: enterOffset)).animation(Motion.rise.delay(0.2)),
            removal: .opacity.combined(with: .offset(x: exitOffset)).animation(Motion.leave)
        )
    }

    var body: some View {
        let currentStep = step
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if showsDevicePicture {
                VaultDevicePicture(mode: .sync, lineProgress: lineProgress, isAllSame: isAllSame)
                    .stands(as: "vault.sync.picture")
            }

            ZStack(alignment: .topLeading) {
                stepContent(currentStep)
                    .id(currentStep)
                    .transition(stepTransition)
            }
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .animation(reduceMotion ? Motion.standard : Motion.rise, value: currentStep)
        }
        .privacySensitive()
        .opacity(scenePhase == .active ? 1 : 0)
        .task { method = await LifeStore.ownerCheckMethod() }
        .onChange(of: sync.pendingResolution) { _, next in
            isPendingUnconfirmed = next != nil
        }
        .onChange(of: currentStep) { _, next in
            isReviewStep.wrappedValue = next == .review
            isStepTitleFocused = true
        }
        .onChange(of: settingsActions.pairedLife) { _, _ in
            closeAll(clearStopped: true)
        }
        .onChange(of: scenePhase) { _, next in
            // Only on `.background`, never `.inactive` (which fires during Face ID).
            if next == .background {
                handleBackground()
            }
        }
        .onChange(of: forceCloseTrigger) { _, _ in
            closeAll(clearStopped: true)
        }
        .onDisappear {
            closeAll(clearStopped: true)
        }
    }

    @ViewBuilder private func stepContent(_ current: Step) -> some View {
        switch current {
        case .start: startView
        case .saveKey: saveKeyView
        case .typeKey: typeKeyView
        case .open: openRememberedView
        case .openKey: openManualView
        case .lost: lostKeyView
        case .stopped(let hadExisting): stoppedView(hadExisting: hadExisting)
        case .review:
            VaultSyncReviewView(
                rows: displayedRows,
                receipts: rowReceipts,
                keyVersion: sync.keyVersion,
                hasRememberedKey: sync.hasRememberedKey,
                isBusy: sync.busy,
                isMac: isMac,
                bulkCopyTick: bulkCopyTick,
                statusText: sync.failure ?? noticeLine,
                isStatusFlagged: sync.failure != nil,
                onCopyAll: { performBulkCopy() },
                onAction: { action, row in performRowAction(action, row: row) },
                onOpenKey: {
                    isGoingBack = false
                    showRecoveryKeyStep = true
                },
                onCompareAgain: { compareAgain() }
            )
        case .recoveryKey:
            VaultSyncRecoveryKeyView(
                keyVersion: sync.keyVersion,
                canRememberKey: sync.canRememberKey,
                rememberKey: sync.rememberKey,
                syncKeyInCloud: sync.syncKeyInCloud,
                isBusy: sync.busy,
                failure: sync.failure,
                canRotate: sync.canRotate,
                canReset: sync.canReset,
                method: method,
                focus: $isStepTitleFocused,
                onToggleRemember: { enabled in
                    sync.setRememberKey(enabled, current: { settingsActions.pairedLife })
                },
                onToggleCloudKey: { enabled in
                    sync.setSyncKeyInCloud(enabled)
                },
                onRotate: {
                    isGoingBack = false
                    entry = ""
                    sync.beginRotation()
                },
                onReset: { confirmErase() },
                onBack: {
                    isGoingBack = true
                    showRecoveryKeyStep = false
                }
            )
        case .changeKey:
            VaultSyncKeyReplaceView(
                isErase: false,
                previousKey: sync.previousRecoveryKey,
                nextKey: sync.nextRecovery,
                entry: $entry,
                isBusy: sync.busy,
                failure: sync.failure,
                focus: $isStepTitleFocused,
                onSubmit: submitChangeKey,
                onCancel: {
                    isGoingBack = true
                    entry = ""
                    sync.cancelRotationOrReset()
                }
            )
        case .erase:
            VaultSyncKeyReplaceView(
                isErase: true,
                previousKey: sync.previousRecoveryKey,
                nextKey: sync.nextRecovery,
                entry: $entry,
                isBusy: sync.busy,
                failure: sync.failure,
                focus: $isStepTitleFocused,
                onSubmit: submitErase,
                onCancel: {
                    isGoingBack = true
                    entry = ""
                    sync.cancelRotationOrReset()
                }
            )
        case .pending:
            VaultSyncPendingView(
                resolution: sync.pendingResolution ?? .checking,
                previousKey: sync.previousRecoveryKey,
                nextKey: sync.nextRecovery,
                isBusy: sync.busy,
                failure: sync.failure,
                focus: $isStepTitleFocused,
                onCheck: { resolvePending(retry: false) },
                onRetry: { resolvePending(retry: true) },
                onCompareAgain: {
                    isGoingBack = false
                    closeAll(clearStopped: true)
                    compare()
                }
            )
        }
    }

    // MARK: Step views

    private var startView: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(
                "Life compares this \(DestinationCopy.device) with the locked copies on your computer. You choose what to copy."
                    + DestinationCopy.vaultSyncDeviceNote
            )
            .font(.body15)
            .foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)

            Button("Compare") { compare() }
                .buttonStyle(.pill(.filled, isBusy: sync.busy, busyStatus: sync.busy ? "Comparing" : nil))
                .disabled(sync.busy)
                .accessibilityIdentifier("vault.sync")
                .stands(as: "vault.sync.primary")

            VaultStatusLine(
                text: sync.failure ?? "Your computer password, 1Password token and signed-in sites never sync.",
                isFlagged: sync.failure != nil
            )
        }
    }

    private var saveKeyView: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            stepHeader(
                "Save your recovery key",
                lead: "It opens the copies on your other devices. Life can’t show it again or reset it for you."
            )
            if let recovery = sync.recovery {
                VaultKeyPlate(key: recovery, title: "Vault recovery key", copyLabel: "Copy recovery key")
            }
            Text("Write it down before you leave Life. Leaving stops setup, and this key won’t work.")
                .font(.body15)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)

            VStack(spacing: Metrics.Spacing.s) {
                Button("I saved it") {
                    isGoingBack = false
                    entry = ""
                    isTypingFirstKey = true
                }
                .buttonStyle(.pill(.filled))
                .stands(as: "vault.sync.primary")

                Button("Cancel") {
                    isGoingBack = true
                    closeAll(clearStopped: true)
                }
                .buttonStyle(.pill(.quiet))
            }
            .padding(.top, Metrics.Spacing.xs)
        }
    }

    private var typeKeyView: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            stepHeader("Type your recovery key", lead: "This makes sure you can read what you saved.")
            keyField(prompt: "Recovery key", submit: submitTypedKey)
            rememberToggle
            VaultSyncCloudKeyToggle(isOn: sync.syncKeyInCloud, isDisabled: sync.busy) { enabled in
                sync.setSyncKeyInCloud(enabled)
            }
            VStack(spacing: Metrics.Spacing.s) {
                Button("Continue", action: submitTypedKey)
                    .buttonStyle(.pill(.filled, isBusy: sync.busy, busyStatus: sync.busy ? "Opening" : nil))
                    .disabled(trimmedEntry.isEmpty || sync.busy)
                    .stands(as: "vault.sync.primary")

                Button("Show the key again") {
                    isGoingBack = true
                    entry = ""
                    isTypingFirstKey = false
                }
                .buttonStyle(.pill(.quiet))
                .disabled(sync.busy)
            }
            VaultStatusLine(text: sync.failure, isFlagged: true)
        }
    }

    private var openRememberedView: some View {
        let check = VaultCopy.checkName(for: method)
        let lead =
            sync.hasRememberedKey
            ? "This \(DestinationCopy.device) remembers your Vault recovery key."
            : "Your Vault recovery key is in iCloud Keychain."
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            stepHeader("Open your copies", lead: lead)
            VStack(spacing: Metrics.Spacing.s) {
                if sync.hasRememberedKey {
                    Button("Open with \(check)") {
                        runSync(keySource: .remembered)
                    }
                    .buttonStyle(.pill(.filled, isBusy: sync.busy, busyStatus: sync.busy ? "Opening" : nil))
                    .disabled(sync.busy)
                    .accessibilityIdentifier("vault.sync.unlockRemembered")
                    .stands(as: "vault.sync.primary")
                }

                if sync.hasCloudKey {
                    Button("Open with iCloud Keychain") {
                        runSync(keySource: .cloud)
                    }
                    .buttonStyle(
                        .pill(
                            sync.hasRememberedKey ? .quiet : .filled,
                            isBusy: sync.busy && !sync.hasRememberedKey,
                            busyStatus: (sync.busy && !sync.hasRememberedKey) ? "Opening" : nil
                        )
                    )
                    .disabled(sync.busy)
                    .accessibilityIdentifier("vault.sync.unlockCloud")
                    .stands(as: sync.hasRememberedKey ? "vault.sync.cloud" : "vault.sync.primary")
                }

                Button("Type the key instead") {
                    isGoingBack = false
                    useManualKey = true
                }
                .buttonStyle(.pill(.quiet))
                .disabled(sync.busy)
            }
            VaultStatusLine(text: sync.failure, isFlagged: true)
        }
    }

    private var openManualView: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            stepHeader(
                "Open your copies",
                lead: "Type your Vault recovery key. You saved it when you set up Sync."
            )
            keyField(prompt: "Recovery key", submit: submitTypedKey)
            rememberToggle
            VStack(spacing: Metrics.Spacing.s) {
                Button("Open", action: submitTypedKey)
                    .buttonStyle(.pill(.filled, isBusy: sync.busy, busyStatus: sync.busy ? "Opening" : nil))
                    .disabled(trimmedEntry.isEmpty || sync.busy)
                    .stands(as: "vault.sync.primary")

                Button("I lost the key") {
                    isGoingBack = false
                    showLostStep = true
                }
                .buttonStyle(.pill(.quiet))
                .disabled(sync.busy)
            }
            VaultStatusLine(text: sync.failure, isFlagged: true)
        }
    }

    private var lostKeyView: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            stepHeader(
                "If the key is lost",
                lead:
                    "Another device that remembers it can change it in Sync. If none does, you can erase the copies on your computer and start again. What’s saved on your devices stays."
            )
            VStack(spacing: Metrics.Spacing.s) {
                Button("Back to typing it") {
                    isGoingBack = true
                    showLostStep = false
                }
                .buttonStyle(.pill(.filled))
                .stands(as: "vault.sync.primary")

                if sync.canReset {
                    Button("Erase computer copies") {
                        confirmErase()
                    }
                    .buttonStyle(.pill(.quiet))
                    .foregroundStyle(Palette.flag)
                    .accessibilityIdentifier("vault.sync.reset")
                }
            }
        }
    }

    private func stoppedView(hadExisting: Bool) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            stepHeader(
                hadExisting ? "Nothing changed" : "Setup stopped",
                lead: hadExisting
                    ? "Your current key still works. The new key you saw won’t."
                    : "Setup stopped when you left Life. The key you saw won’t work. Start again to get a new one."
            )
            Button(hadExisting ? "Compare again" : "Start again") {
                isGoingBack = false
                stoppedReason = nil
                compare()
            }
            .buttonStyle(.pill(.filled, isBusy: sync.busy, busyStatus: sync.busy ? "Comparing" : nil))
            .disabled(sync.busy)
            .stands(as: "vault.sync.primary")
        }
    }

    // MARK: Shared controls

    private var trimmedEntry: String {
        entry.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func stepHeader(_ title: String, lead: String?) -> some View {
        VaultSyncStepHeader(title: title, lead: lead, focus: $isStepTitleFocused)
    }

    private func keyField(prompt: String, submit: @escaping () -> Void) -> some View {
        SignInField(prompt: prompt, text: $entry, content: nil, isSecret: true)
            .onSubmit { if !trimmedEntry.isEmpty { submit() } }
    }

    private var rememberToggle: some View {
        VaultSyncRememberToggle(
            canRememberKey: sync.canRememberKey,
            rememberKey: sync.rememberKey,
            method: method
        ) { enabled in
            sync.setRememberKey(enabled, current: { settingsActions.pairedLife })
        }
    }

    // MARK: Actions

    private func compare() {
        isGoingBack = false
        stoppedReason = nil
        noticeLine = nil
        runSync()
    }

    private func compareAgain() {
        isGoingBack = false
        noticeLine = nil
        rowReceipts = [:]
        bulkCopyTick = false
        runSync(resetSnapshot: true)
    }

    private func submitTypedKey() {
        let typed = entry
        entry = ""
        isGoingBack = false
        runSync(keySource: .manual(typed))
    }

    private func runSync(
        action: VaultSync.Action? = nil,
        keySource: VaultSync.KeySource? = nil,
        resetSnapshot: Bool = false
    ) {
        guard let api = settingsActions.vaultAPI, let logins = settingsActions.savedLogins else { return }
        let cards = PhoneServices.keepsPaymentCards ? settingsActions.savedCards : nil
        let paired = settingsActions.pairedLife
        Task {
            guard scenePhase == .active, paired == settingsActions.pairedLife else { return }
            await sync.run(
                api: api, logins: logins, cards: cards, current: { settingsActions.pairedLife },
                keySource: keySource, action: action)
            if let rows = sync.rows {
                summary.recordCompared(rows: rows)
                if resetSnapshot || displayedRows.isEmpty || action == nil {
                    displayedRows = rows
                    rowReceipts = [:]
                    bulkCopyTick = false
                }
            }
            if action != nil, sync.failure == nil {
                settingsActions.noteVaultChanged()
                await summary.refreshLocal()
            }
        }
    }

    private func performBulkCopy() {
        let newRows = displayedRows.filter { $0.isNew && rowReceipts[$0.id] == nil }
        guard !newRows.isEmpty, let api = settingsActions.vaultAPI, let logins = settingsActions.savedLogins else {
            return
        }
        let cards = PhoneServices.keepsPaymentCards ? settingsActions.savedCards : nil
        let paired = settingsActions.pairedLife
        Task {
            guard scenePhase == .active, paired == settingsActions.pairedLife else { return }
            await sync.run(
                api: api, logins: logins, cards: cards, current: { settingsActions.pairedLife },
                action: .newItems)
            if sync.failure == nil, sync.pendingResolution == nil {
                Haptics.play(.success)
                if let latest = sync.rows { summary.recordCompared(rows: latest) }
                settingsActions.noteVaultChanged()
                await summary.refreshLocal()
                await staggerCopiedReceipts(for: newRows)
            }
        }
    }

    private func staggerCopiedReceipts(for rows: [VaultSync.Row]) async {
        if reduceMotion {
            for row in rows { rowReceipts[row.id] = "Copied" }
            bulkCopyTick = true
            return
        }
        let stepNs: UInt64 = rows.count > 5 ? UInt64(200_000_000 / max(rows.count, 1)) : 40_000_000
        for (index, row) in rows.enumerated() {
            if index > 0 { try? await Task.sleep(nanoseconds: stepNs) }
            withAnimation(Motion.standard) { rowReceipts[row.id] = "Copied" }
        }
        withAnimation(Motion.rise) { bulkCopyTick = true }
    }

    private func performRowAction(_ action: VaultSync.Action, row: VaultSync.Row) {
        guard let api = settingsActions.vaultAPI, let logins = settingsActions.savedLogins else { return }
        let cards = PhoneServices.keepsPaymentCards ? settingsActions.savedCards : nil
        let paired = settingsActions.pairedLife
        let receipt: String =
            switch action {
            case .delete: "Deleted from your computer"
            case .upload, .download:
                row.isNew ? "Copied" : "Replaced"
            case .newItems: "Copied"
            }
        Task {
            guard scenePhase == .active, paired == settingsActions.pairedLife else { return }
            await sync.run(
                api: api, logins: logins, cards: cards, current: { settingsActions.pairedLife },
                action: action)
            if sync.failure == nil, sync.pendingResolution == nil {
                Haptics.play(.success)
                withAnimation(reduceMotion ? nil : Motion.standard) {
                    rowReceipts[row.id] = receipt
                }
                if let latest = sync.rows { summary.recordCompared(rows: latest) }
                settingsActions.noteVaultChanged()
                await summary.refreshLocal()
            }
        }
    }

    private func confirmErase() {
        Haptics.play(.warning)
        let onlyComputer = sync.computerOnlyCount
        let extra = onlyComputer > 0 ? " \(VaultCopy.plural(onlyComputer, "item")) are only on your computer." : ""
        let localScope = isMac ? "Logins" : "Logins and cards"
        door.open(
            .confirm(
                .init(
                    title: "Erase the copies on your computer?",
                    message:
                        "They can’t be brought back. \(localScope) on this \(DestinationCopy.device) stay. Anything only on your computer is lost.\(extra)",
                    action: "Continue",
                    isDestructive: true
                ) {
                    isGoingBack = false
                    entry = ""
                    sync.beginReset()
                }
            ),
            zoom: .system
        )
    }

    private func submitChangeKey() {
        let typed = entry
        entry = ""
        guard let api = settingsActions.vaultAPI, let logins = settingsActions.savedLogins else { return }
        let cards = PhoneServices.keepsPaymentCards ? settingsActions.savedCards : nil
        let paired = settingsActions.pairedLife
        Task {
            guard scenePhase == .active, paired == settingsActions.pairedLife else { return }
            await sync.confirmRotation(
                api: api, logins: logins, cards: cards, current: { settingsActions.pairedLife }, entry: typed)
            if !sync.isRotating && sync.pendingResolution == nil && sync.failure == nil {
                Haptics.play(.success)
                showRecoveryKeyStep = false
                noticeLine = "Your key was changed. Use the new one on your other devices."
                if let latest = sync.rows {
                    displayedRows = latest
                    rowReceipts = [:]
                    summary.recordCompared(rows: latest)
                }
            }
        }
    }

    private func submitErase() {
        let typed = entry
        entry = ""
        guard let api = settingsActions.vaultAPI, let logins = settingsActions.savedLogins else { return }
        let cards = PhoneServices.keepsPaymentCards ? settingsActions.savedCards : nil
        let paired = settingsActions.pairedLife
        Task {
            guard scenePhase == .active, paired == settingsActions.pairedLife else { return }
            await sync.confirmReset(
                api: api, logins: logins, cards: cards, current: { settingsActions.pairedLife }, entry: typed)
            if !sync.isResetting && sync.pendingResolution == nil && sync.failure == nil {
                Haptics.play(.success)
                showRecoveryKeyStep = false
                showLostStep = false
                noticeLine = "Erased. Your new key is ready."
                if let latest = sync.rows {
                    displayedRows = latest
                    rowReceipts = [:]
                    summary.recordCompared(rows: latest)
                }
            }
        }
    }

    private func resolvePending(retry: Bool) {
        guard let api = settingsActions.vaultAPI, let logins = settingsActions.savedLogins else { return }
        let cards = PhoneServices.keepsPaymentCards ? settingsActions.savedCards : nil
        let paired = settingsActions.pairedLife
        Task {
            guard scenePhase == .active, paired == settingsActions.pairedLife else { return }
            await sync.resolvePending(
                api: api, logins: logins, cards: cards, current: { settingsActions.pairedLife },
                retryIfUnchanged: retry)
            if sync.pendingResolution == nil && sync.failure == nil {
                Haptics.play(.success)
                showRecoveryKeyStep = false
                if let latest = sync.rows {
                    displayedRows = latest
                    rowReceipts = [:]
                    summary.recordCompared(rows: latest)
                }
                settingsActions.noteVaultChanged()
                await summary.refreshLocal()
            }
        }
    }

    private func handleBackground() {
        // Set non-secret `stoppedReason` RIGHT BEFORE `sync.close()` if leaving during key setup, change, or erase.
        switch step {
        case .saveKey, .typeKey:
            stoppedReason = false
        case .changeKey, .erase:
            stoppedReason = true
        default:
            stoppedReason = nil
        }
        closeAll(clearStopped: false)
    }

    private func closeAll(clearStopped: Bool) {
        entry = ""
        isTypingFirstKey = false
        useManualKey = false
        showLostStep = false
        showRecoveryKeyStep = false
        noticeLine = nil
        displayedRows = []
        rowReceipts = [:]
        bulkCopyTick = false
        if clearStopped { stoppedReason = nil }
        sync.close()
        isPendingUnconfirmed = false
    }
}
