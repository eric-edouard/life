import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One messaging network as Life last read it: its chats' reach, its sign-in, or both.
struct MessagingNetwork: Identifiable {
    let source: String
    let label: String
    var reach: ListedReach?
    var integration: Integration?
    var notify: ChatNotify?

    var id: String { source }

    /// The networks he has, then those he could sign in to.
    static func all(reaches: [ListedReach], integrations: IntegrationList?) -> [MessagingNetwork] {
        let held = reaches.map {
            MessagingNetwork(
                source: $0.source, label: $0.label, reach: $0,
                integration: integrations?.integration("network:\($0.source)"), notify: $0.notify)
        }
        let others = (integrations?.messaging ?? []).compactMap { integration -> MessagingNetwork? in
            guard let source = integration.network, integration.isHiddenInSetup != true,
                !held.contains(where: { $0.source == source })
            else { return nil }
            return MessagingNetwork(source: source, label: integration.name, integration: integration)
        }
        return held + others
    }

    var isFlagged: Bool { reach?.isFlaggedInSettings(in: integration) ?? (integration?.needsSignIn == true) }

    /// Whether it is signed in, in words.
    var connection: String {
        if let reach {
            // The sign-in decides, as on Data sources: "Read only" would hide why.
            if integration?.needsSignIn == true, integration?.needsFullDiskAccess != true { return "Signed out" }
            let word = reach.availability(in: integration)
            return reach.reach.state == .ready && integration?.needsFullDiskAccess != true ? "Signed in" : word
        }
        if integration?.needsFullDiskAccess == true { return "Needs access" }
        if integration?.needsSignIn == true { return "Signed out" }
        return switch integration?.state {
        case .off, .waitingOnUser: "Not connected"
        case .connecting: "Connecting"
        case .working: "Signed in"
        case .broken: "Disconnected"
        case .unknown, nil: "Unknown"
        }
    }

    var detail: String {
        guard let notify, !isFlagged else { return connection }
        return "\(connection). Draft notifications: \(notify.title.lowercased())"
    }

    var canSignInHere: Bool { integration?.canReconnectFromPhone == true && integration?.needsFullDiskAccess != true }
}

@MainActor extension LifeStore {
    var messagingNetworks: [MessagingNetwork] {
        MessagingNetwork.all(
            reaches: messaging.list.read.value?.networkReach ?? [], integrations: integrations.value
        )
        .map { network in
            var network = network
            if network.reach != nil {
                network.notify = messaging.list.notify(of: .source(network.source), read: network.notify) ?? .on
            }
            return network
        }
    }

    func refreshNetworks() async {
        async let chats: Void = messaging.list.refresh()
        async let integrations: Void = refreshIntegrations()
        async let settings: Void = refreshSettings()
        _ = await (chats, integrations, settings)
    }
}

/// His messaging networks, each opening its sign-in and its choices.
struct MessagingNetworksPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let networks = life.messagingNetworks
        SettingsPageScaffold(title: "Messaging networks", ask: .home) {
            MessagingOutOfReach()
            if networks.isEmpty {
                if messaging.list.read.value == nil {
                    ReadWait(state: messaging.list.read)
                } else if integrations.value == nil {
                    ReadWait(state: integrations[""])
                } else {
                    Text("None yet.").font(.titleLight).foregroundStyle(Palette.muted)
                }
            }
            NetworkRows(networks: networks) { door.openSettings(.messagingNetwork($0.source)) }
            SkipSetupStep(place: .page(.messagingNetworks))
        }
        .refreshes { await life.refreshNetworks() }
        .task { await life.refreshNetworks() }
    }
}

private struct NetworkRows: View {
    let networks: [MessagingNetwork]
    let open: (MessagingNetwork) -> Void

    var body: some View {
        ForEach(networks) { network in
            SettingsRowButton(
                title: network.label, detail: network.detail, isFlagged: network.isFlagged,
                tile: ProductTile(product: KnownProduct(id: network.source), name: network.label)
            ) { open(network) }
        }
    }
}

/// One network: signed in or not, when its drafts notify him, and what its people see of him.
struct MessagingNetworkPage: View {
    let source: String
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door

    private var list: ChatListStore { messaging.list }

    var body: some View {
        let network = life.messagingNetworks.first { $0.source == source }
        SettingsPageScaffold(title: network?.label ?? NetworkName.name(source), ask: .home) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                MessagingOutOfReach()
                if let network {
                    connection(network)
                    RemindAgain(ids: ["network:\(source)"], about: "When \(network.label) is signed out")
                    if let reach = network.reach { choices(reach, notify: network.notify ?? .on) }
                } else if list.read.value == nil {
                    ReadWait(state: list.read)
                } else {
                    ReadWait(state: integrations[""], missing: "Not connected")
                }
            }
        }
        .task { await life.refreshNetworks() }
    }

    @ViewBuilder private func connection(_ network: MessagingNetwork) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            SettingsFactRow(title: "Sign-in", detail: network.connection, isFlagged: network.isFlagged) {
                if network.canSignInHere {
                    if let ref = life.signInCard(for: source)?.signInPINRef(for: source) {
                        GlassKey(title: PhoneCopy.showSignInPIN, isDisabled: life.isOutOfReach) {
                            door.openSignInCard(ref)
                        }
                    } else {
                        GlassKey(
                            title: network.integration?.needsSignIn == true ? PhoneCopy.reconnect : "Connect",
                            isDisabled: life.isOutOfReach
                        ) { door.openSettings(.reconnectNetwork(source: source, label: network.label)) }
                        .accessibilityIdentifier(AID.reconnectNetwork(source))
                    }
                }
            }
            if let note = network.reach?.settingsNote(in: network.integration) {
                Text(note.text).font(.line).foregroundStyle(note.isFlagged ? Palette.flag : Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let step = settings.value?.macStep("network:\(source)") {
                ComputerStepRow(step: step)
            }
        }
    }

    @ViewBuilder private func choices(_ reach: ListedReach, notify: ChatNotify) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            SettingsGroupTitle(title: "Draft notifications")
            ChoiceSelector(
                label: "Draft notifications", choices: ChatNotify.levels.map { ($0, $0.title) }, selection: notify
            ) { picked in
                guard picked != notify else { return }
                Task { await list.notify(picked, for: .source(source)) }
            }
            Text(notify.note).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            SettingsFailure(text: list.refusal(.notify(.source(source))))
        }
        .disabled(life.isOutOfReach)
        let signals = ChatSignal.allCases.filter { reach.takes[$0] }
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            ForEach(signals, id: \.self) { signal in
                SettingsSwitchLine(
                    title: signal.title, isOn: list.isOn(signal, in: reach),
                    failure: list.refusal(.signal(source, signal))
                ) { isOn in
                    Task { await list.changeSignal(signal, on: isOn, source: source) }
                }
            }
            if signals.isEmpty {
                SettingsAside(text: "\(reach.label) has no read receipt or typing settings for Life.")
            }
        }
        .disabled(life.isOutOfReach)
    }
}

#if DEBUG
    #Preview("Networks: signed in, signed out, not connected, unknown") {
        let reaches: [ListedReach] = CatalogView.fixture(
            #"[{"source":"whatsapp","label":"WhatsApp","unread":2,"state":"ready","notify":"on","signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":true,"typing":true}},{"source":"telegram","label":"Telegram","unread":0,"state":"signed_out","notify":"quiet","signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":true,"typing":true}},{"source":"imessage","label":"iMessage","unread":0,"state":"down","reads":true,"notify":"quiet","signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":false,"typing":false}}]"#
        )
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                NetworkRows(
                    networks: MessagingNetwork.all(reaches: reaches, integrations: nil)
                        + [MessagingNetwork(source: "line", label: "LINE")]
                ) { _ in /* made up */ }
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
