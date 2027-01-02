import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

struct VaultSyncSection: View {
    @Environment(LifeStore.self) private var life
    @Environment(\.scenePhase) private var phase
    @State private var sync = VaultSync()
    @State private var entry = ""
    @State private var confirming: VaultSync.Action?
    let refresh: () -> Void

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            SettingsGroupTitle(title: "Sync with your computer")
            if let failure = sync.failure { SettingsNoteLine(text: failure) }
            if sync.busy {
                ProgressView("Checking your Vault")
            } else if sync.needsKey {
                if let recovery = sync.recovery {
                    SettingsNoteLine(
                        text:
                            "Write down this key or save it on another device. Leaving this screen cancels setup. You’ll need the key each time you sync."
                    )
                    Text(verbatim: recovery).font(.body.monospaced()).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    SettingsNoteLine(text: "Enter it again to confirm you’ve saved it.")
                } else {
                    SettingsNoteLine(text: "Enter your Vault sync key to open the encrypted copies on your computer.")
                }
                SecureField("Recovery key", text: $entry).autocorrectionDisabled().textInputAutocapitalization(.never)
                Button("Review items") { run(entry: entry) }.buttonStyle(.pill(.filled)).disabled(entry.isEmpty)
            } else if let rows = sync.rows {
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
                Button("Check again") { run() }
            } else {
                SettingsNoteLine(
                    text: PhoneServices.keepsPaymentCards
                        ? "Compare logins and cards. You choose what to copy. Your computer keeps encrypted copies."
                        : "Compare logins and choose what to copy. Your computer keeps encrypted copies. Sync cards on your phone."
                )
                Button("Review sync") { run() }.buttonStyle(.pill(.filled)).accessibilityIdentifier("vault.sync")
            }
            if sync.busy || sync.needsKey || sync.rows != nil || sync.failure != nil {
                Button("Close sync") { close() }
            }
        }
        .privacySensitive()
        .opacity(phase == .active ? 1 : 0)
        .onChange(of: life.pairedLife) { close() }
        .onChange(of: phase) { if phase == .background { close() } }
        .onDisappear { close() }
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

    private func run(_ action: VaultSync.Action? = nil, entry: String? = nil) {
        self.entry = ""
        confirming = nil
        let paired = life.pairedLife
        Task {
            guard phase == .active, paired == life.pairedLife else { return }
            await sync.run(
                api: life.api, logins: life.savedLogins, cards: PhoneServices.keepsPaymentCards ? life.savedCards : nil,
                current: { life.pairedLife }, entry: entry, action: action)
            if action != nil { refresh() }
        }
    }
}
