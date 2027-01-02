import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// The same sync as a sheet, for setup's logins page.
struct VaultSyncSheet: View {
    let close: () -> Void

    var body: some View {
        VaultSyncSection {}
            .frame(maxWidth: .infinity, alignment: .leading)
            .sheetScroll { SheetHeader(title: "Your Vault", close: close) }
            .fittedSheet()
    }
}

struct VaultSyncSection: View {
    @Environment(LifeStore.self) private var life
    @Environment(VaultStore.self) private var vault
    @Environment(\.scenePhase) private var phase
    @State private var sync = VaultSync()
    @State private var entry = ""
    @State private var confirming: VaultSync.Action?
    let refresh: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            SettingsGroupTitle(title: "Sync with your computer")
            if let failure = sync.failure { SettingsNoteLine(text: failure) }
            if sync.busy {
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                    Text("Checking your Vault")
                }
            } else if sync.pendingResolution != nil {
                pendingView
            } else if sync.isRotating {
                rotationView
            } else if sync.isResetting {
                resetView
            } else if sync.needsKey {
                needsKeyView
            } else if let rows = sync.rows {
                rowsView(rows)
            } else {
                SettingsNoteLine(
                    text: PhoneServices.keepsPaymentCards
                        ? "Compare logins and cards. You choose what to copy. Your computer keeps encrypted copies."
                        : "Compare logins and choose what to copy. Your computer keeps encrypted copies. Sync cards on your phone."
                )
                Button("Review sync") { run() }.buttonStyle(.pill(.filled)).accessibilityIdentifier("vault.sync")
            }
            if sync.busy || sync.needsKey || sync.rows != nil || sync.failure != nil || sync.isRotating
                || sync.isResetting || sync.pendingResolution != nil
            {
                Button("Close sync") { close() }
            }
        }
        .privacySensitive()
        .opacity(phase == .active ? 1 : 0)
        .onChange(of: life.pairedLife) { close() }
        .onChange(of: phase) { if phase == .background { close() } }
        .onDisappear { close() }
    }

    @ViewBuilder private var needsKeyView: some View {
        if let recovery = sync.recovery {
            SettingsNoteLine(
                text:
                    "Write down this key or save it on another device. Leaving this screen cancels setup."
            )
            keyBlock(recovery, copyLabel: "Copy recovery key")
            SettingsNoteLine(text: "Enter it again to confirm you’ve saved it.")
        } else {
            SettingsNoteLine(text: "Enter your Vault sync key to open the encrypted copies on your computer.")
            if sync.hasRememberedKey {
                Button("Unlock remembered key") { run(keySource: .remembered) }
                    .buttonStyle(.pill(.filled))
                    .accessibilityIdentifier("vault.sync.unlockRemembered")
            }
            if sync.hasCloudKey {
                Button("Unlock key from iCloud Keychain") { run(keySource: .cloud) }
                    .buttonStyle(.pill(sync.hasRememberedKey ? .quiet : .filled))
                    .accessibilityIdentifier("vault.sync.unlockCloud")
            }
        }
        if sync.canRememberKey {
            Toggle(
                "Remember key on this \(DestinationCopy.device)",
                isOn: Binding(
                    get: { sync.rememberKey },
                    set: { sync.setRememberKey($0, current: { life.pairedLife }) })
            )
            .font(.line)
        }
        if sync.recovery != nil { cloudKeyToggle }
        SecureField("Recovery key", text: $entry).autocorrectionDisabled().textInputAutocapitalization(.never)
        Button("Review items") { run(keySource: .manual(entry)) }.buttonStyle(.pill(.filled)).disabled(entry.isEmpty)
        resetButton
    }

    @ViewBuilder private func rowsView(_ rows: [VaultSync.Row]) -> some View {
        if let version = sync.keyVersion {
            SettingsNoteLine(
                text: version == "v1"
                    ? "Key format: v1. Rotate to upgrade to a grouped checksummed v2 key."
                    : "Key format: v2"
            )
        }
        if rows.isEmpty { SettingsNoteLine(text: "No items to sync yet.") }
        let newCount = rows.filter(\.isNew).count
        if newCount > 0 {
            SettingsNoteLine(text: "Copy new items both ways. Items that differ stay as they are.")
            Button("Sync new items (\(newCount))") { run(.newItems) }.buttonStyle(.pill(.filled))
        }
        ForEach(rows) { row in
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(verbatim: row.title).font(.bodyStrong)
                Text(detail(row.state)).font(.line).foregroundStyle(Palette.muted)
                controls(row)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        if sync.canRememberKey {
            Toggle(
                "Remember key on this \(DestinationCopy.device)",
                isOn: Binding(
                    get: { sync.rememberKey },
                    set: { sync.setRememberKey($0, current: { life.pairedLife }) })
            )
            .font(.line)
        }
        cloudKeyToggle
        Button("Check again") { run() }
        if sync.canRotate {
            Button("Rotate key") {
                entry = ""
                confirming = nil
                sync.beginRotation()
            }
            .accessibilityIdentifier("vault.sync.rotate")
        }
        resetButton
    }

    @ViewBuilder private var cloudKeyToggle: some View {
        Toggle(
            "Sync key in iCloud Keychain",
            isOn: Binding(get: { sync.syncKeyInCloud }, set: { sync.setSyncKeyInCloud($0) })
        )
        .font(.line)
        .accessibilityIdentifier("vault.sync.cloudKey")
        SettingsNoteLine(
            text:
                "End-to-end encrypted by Apple so another iPhone or Mac can unlock your Vault after Face ID, Touch ID or your passcode. Turning it off removes the key from iCloud Keychain."
        )
    }

    @ViewBuilder private var resetButton: some View {
        if sync.canReset {
            Button("Reset computer copies", role: .destructive) {
                entry = ""
                confirming = nil
                sync.beginReset()
            }
            .accessibilityIdentifier("vault.sync.reset")
        }
    }

    @ViewBuilder private var rotationView: some View {
        SettingsNoteLine(
            text:
                "Save both keys until rotation finishes. All encrypted copies on your computer will be re-sealed with the new key."
        )
        if let old = sync.previousRecoveryKey {
            Text("Current key").font(.bodyStrong)
            keyBlock(old, copyLabel: "Copy current key")
        }
        if let next = sync.nextRecovery {
            Text("New key").font(.bodyStrong)
            keyBlock(next, copyLabel: "Copy new key")
        }
        SettingsNoteLine(text: "Enter the new key to confirm you saved it.")
        SecureField("New recovery key", text: $entry).autocorrectionDisabled().textInputAutocapitalization(.never)
        Button("Confirm rotation") { confirmRotation() }
            .buttonStyle(.pill(.filled))
            .disabled(entry.isEmpty)
        Button("Cancel") {
            entry = ""
            sync.cancelRotationOrReset()
        }
    }

    @ViewBuilder private var resetView: some View {
        SettingsNoteLine(
            text:
                "This deletes all encrypted copies on your computer. Saved items on this \(DestinationCopy.device) stay."
        )
        if let old = sync.previousRecoveryKey {
            Text("Previous key").font(.bodyStrong)
            keyBlock(old, copyLabel: "Copy previous key")
        }
        if let next = sync.nextRecovery {
            Text("New key").font(.bodyStrong)
            keyBlock(next, copyLabel: "Copy new key")
        }
        SettingsNoteLine(text: "Enter the new key to confirm you saved it and reset your computer’s copies.")
        SecureField("New recovery key", text: $entry).autocorrectionDisabled().textInputAutocapitalization(.never)
        Button("Confirm reset", role: .destructive) { confirmReset() }
            .buttonStyle(.pill(.filled))
            .disabled(entry.isEmpty)
        Button("Cancel") {
            entry = ""
            sync.cancelRotationOrReset()
        }
    }

    @ViewBuilder private var pendingView: some View {
        SettingsNoteLine(
            text: "Keep this screen open and check status. Leaving locks your Vault and clears the keys shown here.")
        if let old = sync.previousRecoveryKey {
            Text("Previous key").font(.bodyStrong)
            keyBlock(old, copyLabel: "Copy previous key")
        }
        if let next = sync.nextRecovery {
            Text("New key").font(.bodyStrong)
            keyBlock(next, copyLabel: "Copy new key")
        }
        Button("Check status") { resolvePending(retry: false) }.buttonStyle(.pill(.filled))
        if sync.pendingResolution == .retryable {
            Button("Retry") { resolvePending(retry: true) }
        }
        if sync.pendingResolution == .needsReload {
            Button("Reload Vault") {
                close()
                run()
            }
        }
    }

    private func keyBlock(_ text: String, copyLabel: String) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text(verbatim: text)
                .font(.body.monospaced())
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            CopyButton(text: text, label: copyLabel, expiresAt: Date().addingTimeInterval(120), localOnly: true)
        }
    }

    private func detail(_ state: VaultSync.Row.State) -> String {
        switch state {
        case .local: "Only on this \(DestinationCopy.device)"
        case .computer: "Only on your computer"
        case .synced: "Synced"
        case .conflict: "The copies differ. Choose which one to keep."
        case .expired: "Expired. This card won’t sync."
        case .duplicate: "Multiple computer copies. Choose one to save here."
        case .duplicateMatch: "Multiple computer copies. This one matches this device."
        }
    }

    @ViewBuilder private func controls(_ row: VaultSync.Row) -> some View {
        if let confirming, matches(confirming, row.id) {
            Text(consequence(confirming)).font(.line)
            Button("Confirm", role: .destructive) { run(confirming) }
            Button("Cancel") { self.confirming = nil }
        } else {
            switch row.state {
            case .local: Button("Copy to computer") { run(.upload(row.id)) }
            case .computer: Button("Save here") { run(.download(row.id)) }
            case .conflict:
                Button("Keep this \(DestinationCopy.device)’s copy") { confirming = .upload(row.id) }
                Button("Keep computer copy") { confirming = .download(row.id) }
            case .duplicate: Button("Use this copy") { confirming = .download(row.id) }
            case .synced, .duplicateMatch, .expired: EmptyView()
            }
            if row.state != .local {
                Button("Delete computer copy", role: .destructive) { confirming = .delete(row.id) }
            }
        }
    }

    private func matches(_ action: VaultSync.Action, _ id: UUID) -> Bool {
        switch action {
        case .upload(let row), .download(let row), .delete(let row): row == id
        case .newItems: false
        }
    }

    private func consequence(_ action: VaultSync.Action) -> String {
        switch action {
        case .upload: "Replace the copy on your computer?"
        case .download: "Replace the copy on this \(DestinationCopy.device)?"
        case .delete: "Delete only the encrypted copy on your computer? Saved items on your devices stay."
        case .newItems: ""
        }
    }

    private func close() {
        entry = ""
        confirming = nil
        sync.close()
    }

    private func run(_ action: VaultSync.Action? = nil, keySource: VaultSync.KeySource? = nil) {
        self.entry = ""
        confirming = nil
        let paired = life.pairedLife
        Task {
            guard phase == .active, paired == life.pairedLife else { return }
            await sync.run(
                api: life.api, logins: vault.savedLogins,
                cards: PhoneServices.keepsPaymentCards ? vault.savedCards : nil,
                current: { life.pairedLife }, keySource: keySource, action: action)
            if action != nil { refresh() }
        }
    }

    private func confirmRotation() {
        let typed = entry
        entry = ""
        let paired = life.pairedLife
        Task {
            guard phase == .active, paired == life.pairedLife else { return }
            await sync.confirmRotation(
                api: life.api, logins: vault.savedLogins,
                cards: PhoneServices.keepsPaymentCards ? vault.savedCards : nil,
                current: { life.pairedLife }, entry: typed)
            refresh()
        }
    }

    private func confirmReset() {
        let typed = entry
        entry = ""
        let paired = life.pairedLife
        Task {
            guard phase == .active, paired == life.pairedLife else { return }
            await sync.confirmReset(
                api: life.api, logins: vault.savedLogins,
                cards: PhoneServices.keepsPaymentCards ? vault.savedCards : nil,
                current: { life.pairedLife }, entry: typed)
            refresh()
        }
    }

    private func resolvePending(retry: Bool) {
        let paired = life.pairedLife
        Task {
            guard phase == .active, paired == life.pairedLife else { return }
            await sync.resolvePending(
                api: life.api, logins: vault.savedLogins,
                cards: PhoneServices.keepsPaymentCards ? vault.savedCards : nil,
                current: { life.pairedLife }, retryIfUnchanged: retry)
            refresh()
        }
    }
}
