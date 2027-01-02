import LocalAuthentication
import LifeMessaging
import LifeNavigation
import LifeUI
import SwiftUI

struct OwnerCodesPage: View {
    @Environment(MessagingStore.self) private var messaging
    @Environment(\.scenePhase) private var phase
    @State private var key = ""
    @State private var selected: OwnerCodes.Item?
    @State private var deleting: OwnerCodes.Item?
    @State private var unlockTitle: String?
    @State private var hasCheckedBiometry = false
    private var codes: OwnerCodes { messaging.codes }

    @concurrent nonisolated private static func readUnlockTitle() async -> String? {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return nil }
        switch context.biometryType {
        case .faceID: return "Show with Face ID"
        case .touchID: return "Show with Touch ID"
        default: return "Show codes"
        }
    }

    var body: some View {
        SettingsPageScaffold(
            title: "Codes and passwords", question: "What people sent you in messages, kept locked.", ask: .security
        ) {
            if let failure = codes.failure { SettingsNoteLine(text: failure) }
            if codes.checkingDeletions {
                SettingsNoteLine(text: "Open here while connected to confirm deletions on your computer.")
            }
            if codes.pending {
                SettingsNoteLine(text: "Waiting for your computer. This save isn’t confirmed.")
                Button("Cancel pending save") { perform { await codes.remove(nil) } }
            }
            if let recovery = codes.recoveryCode {
                SettingsNoteLine(
                    text:
                        "Keep this recovery key in your password manager. Without it or this device, Life can’t open your saved copies."
                )
                Text(verbatim: recovery).font(.body.monospaced()).privacySensitive()
                Button("I’ve kept my recovery key") {
                    perform {
                        if let selected {
                            await codes.show(selected, save: true, acknowledged: true)
                        } else {
                            await codes.unlock(acknowledged: true)
                        }
                    }
                }.buttonStyle(.pill(.filled))
            } else if codes.needsKey {
                SettingsNoteLine(
                    text: "Your copies are sealed on your computer. Enter your Codes recovery key to open them here.")
                SecureField("Codes recovery key", text: $key).autocorrectionDisabled().textInputAutocapitalization(
                    .never)
                Text("This is not the key for Sync in Your Vault.")
                    .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                Button("Use my Codes recovery key") {
                    let entry = key
                    key = ""
                    perform { await codes.unlock(code: entry) }
                }.buttonStyle(.pill(.filled))
            } else if codes.unlocked {
                if codes.items.isEmpty {
                    SettingsNoteLine(text: "None yet. Open a message with a code to find it here.")
                }
                ForEach(codes.items.filter { !$0.sensitive }) { item in row(item) }
                if codes.items.contains(where: { $0.sensitive }) {
                    Text("Asks every time").font(.headline)
                    ForEach(codes.items.filter { $0.sensitive }) { item in row(item) }
                }
                if codes.hasRecoveryKey {
                    Button("Show recovery key") {
                        selected = nil
                        perform { await codes.showRecoveryKey() }
                    }
                }
                Button("Lock now") { codes.lock() }
            } else {
                SettingsNoteLine(text: "\(codes.items.count) on this device · Locked")
                if let unlockTitle {
                    Button(unlockTitle) { perform { await codes.unlock() } }.buttonStyle(.pill(.filled))
                } else if hasCheckedBiometry {
                    SettingsNoteLine(
                        text:
                            "Set a passcode or login password in device settings first. Life needs a device that locks."
                    )
                }
            }
            if codes.enabled {
                SettingsNoteLine(
                    text:
                        "Linked codes go when their messages are deleted. Copies you save separately stay until you delete them here. One-time codes are never kept."
                )
                Button("Stop keeping new codes") { perform { await codes.disable() } }
            } else if unlockTitle != nil {
                SettingsNoteLine(
                    text:
                        "Keep codes from messages you open on this device. Life only keeps a reference to recovery phrases and private keys unless you save a copy."
                )
                Button("Keep them ready") { perform { await codes.enable() } }.buttonStyle(.pill(.filled))
            }
        }
        .disabled(codes.busy)
        .task {
            unlockTitle = await Self.readUnlockTitle()
            hasCheckedBiometry = true
        }
        .onDisappear { clear() }
        .onChange(of: phase) { if phase == .background { clear() } }
        .onChange(of: codes.unlocked) { if !codes.unlocked { key = ""; selected = nil; deleting = nil } }
    }

    private func perform(_ action: @escaping @MainActor () async -> Void) {
        Task { await action() }
    }

    private func clear() {
        key = ""
        selected = nil
        deleting = nil
        codes.lock()
    }

    private func row(_ item: OwnerCodes.Item) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            CodeRevealRow(item: item)
            if item.saved {
                if deleting?.id == item.id {
                    SettingsNoteLine(text: "Delete this saved copy from your devices and computer?")
                    Button("Delete saved copy", role: .destructive) {
                        deleting = nil
                        perform { await codes.remove(item) }
                    }
                    Button("Cancel") { deleting = nil }
                } else {
                    Button("Delete saved copy", role: .destructive) { deleting = item }
                }
            }
            if selected?.id == item.id {
                SettingsNoteLine(
                    text: item.sensitive
                        ? "Anyone with this can take control. This copy stays after the message is deleted."
                        : "This encrypted copy stays even if the message is deleted.")
                Button(item.saved ? "Replace saved copy" : "Save separately") {
                    perform { await codes.show(item, save: true) }
                }
                Button("Cancel") { selected = nil }
            } else if !item.saved || codes.canReplace(item) {
                Button(item.saved ? "Update from message" : "Keep a separate copy") { selected = item }
            }
        }.padding(.vertical, Metrics.Spacing.m)
    }
}

struct CodeRevealRow: View {
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.scenePhase) private var phase
    @State private var presenter = UUID()
    let item: OwnerCodes.Item
    var inline = false
    private var codes: OwnerCodes { messaging.codes }

    var body: some View {
        let name = codes.context(item)
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack {
                Glyph(.lock)
                Text(name ?? item.title).font(.headline)
                Spacer()
                if codes.presenter != presenter || codes.showing != item.id {
                    Button(item.sensitive && !item.saved ? "See source" : "Show") { show() }
                        .buttonStyle(.pill(.filled)).disabled(codes.busy)
                }
            }
            SettingsNoteLine(
                text: [
                    name == nil ? nil : item.title, item.network,
                    item.date.formatted(date: .abbreviated, time: .omitted),
                    item.saved ? "Saved copy" : (item.sensitive ? "Not kept" : "Linked to message"),
                ]
                .compactMap { $0 }.joined(separator: " · "))
            if inline, codes.failedPresenter == presenter, let failure = codes.failure {
                SettingsNoteLine(text: failure)
            }
            if codes.presenter == presenter, codes.showing == item.id {
                if let value = codes.value {
                    if item.phrase {
                        ForEach(Array(value.split(separator: " ").enumerated()), id: \.offset) { index, word in
                            Text(verbatim: "\(index + 1). \(word)").privacySensitive()
                        }
                    } else {
                        Text(verbatim: value).font(.titleLight).privacySensitive()
                    }
                    if !item.sensitive {
                        CopyButton(text: value, label: "Copy", expiresAt: .now.addingTimeInterval(30), localOnly: true)
                    }
                    SettingsNoteLine(text: "Hides automatically within 30 seconds.")
                }
                if let date = codes.lastVerified {
                    SettingsNoteLine(text: "Offline. Last checked \(date.formatted()). Later changes may be missing.")
                }
                if let door, let source = codes.source, let chat = codes.chat {
                    Button("Open message") {
                        codes.lock()
                        door.open(
                            .messaging(.chatPage(ChatPagePresentation(target: .chat(chat), around: source))),
                            zoom: .system)
                    }
                }
                Button("Hide") { inline ? codes.lock() : codes.hide() }
            }
        }
        .textSelection(.disabled)
        .padding(.vertical, Metrics.Spacing.m)
        .onDisappear {
            request?.cancel(); codes.leave(presenter)
        }
        .onChange(of: phase) { if phase == .background { codes.leave(presenter) } }
    }

    @State private var request: Task<Void, Never>?

    private func show() {
        request = Task { await codes.show(item, presenter: presenter) }
    }
}
