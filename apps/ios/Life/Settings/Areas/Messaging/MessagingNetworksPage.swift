import LifeSettingsMeta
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
    var messagesOn = false

    var id: String { source }

    /// The networks he has, then those he could sign in to.
    static func all(reaches: [ListedReach], integrations: IntegrationList?) -> [MessagingNetwork] {
        let held = reaches.map {
            MessagingNetwork(
                source: $0.source, label: $0.label, reach: $0,
                integration: integrations?.integration(ofNetwork: $0.source), notify: $0.notify)
        }
        let others = (integrations?.messaging ?? []).compactMap { integration -> MessagingNetwork? in
            guard let source = integration.network, integration.isHiddenInSetup != true,
                !held.contains(where: { $0.source == source })
            else { return nil }
            return MessagingNetwork(source: source, label: integration.name, integration: integration)
        }
        // iMessage is no bridge, so it is listed by Life's own source, chats or not.
        let imessage = integrations?.integration("source:imessage").flatMap { integration -> MessagingNetwork? in
            held.contains(where: { $0.source == "imessage" }) || integration.state == .off
                ? nil : MessagingNetwork(source: "imessage", label: integration.name, integration: integration)
        }
        return held + others + [imessage].compactMap(\.self)
    }

    var isFlagged: Bool {
        reach?.isFlaggedInSettings(in: integration)
            ?? (integration?.needsSignIn == true || integration?.needsFullDiskAccess == true)
    }

    /// Whether it is signed in, in words.
    var connection: String {
        if integration?.needsFullDiskAccess == true { return "Needs Full Disk Access" }
        if let reach {
            // The sign-in decides, as on Data sources: "Read only" would hide why.
            if integration?.needsSignIn == true { return "Signed out" }
            return reach.reach.state == .ready ? Self.signedIn : reach.availability(in: integration)
        }
        if integration?.needsSignIn == true { return "Signed out" }
        return switch integration?.state {
        case .off, .waitingOnUser: "Not connected"
        case .connecting: "Connecting"
        case .working: Self.signedIn
        case .broken: "Disconnected"
        case .unknown, nil: "Unknown"
        }
    }

    /// Whether it works, or what is wrong with it.
    var detail: String {
        guard let notify, connection == Self.signedIn else { return connection }
        return switch (messagesOn, notify) {
        case (true, .on), (true, .unknown): "Notifies you of messages and drafts"
        case (true, .quiet): "Notifies you of messages. Drafts arrive quietly"
        case (true, .off): "Notifies you of messages only"
        case (false, .on), (false, .unknown): "Notifies you of drafts only"
        case (false, .quiet): "Drafts arrive quietly"
        case (false, .off): "No notifications"
        }
    }

    static let signedIn = "Signed in"

    /// His phone can sign in to it, or add it; Full Disk Access comes first where it is missing.
    var canSignInHere: Bool {
        guard integration?.needsFullDiskAccess != true else { return false }
        return integration?.canReconnectFromPhone == true || integration?.canAddFromPhone == true || isMessagesAbsent
    }

    /// iMessage: Messages was never set up on the computer.
    private var isMessagesAbsent: Bool { source == "imessage" && integration?.storeAbsent == true }

    /// Never connected: it goes under "Add another".
    var isOffered: Bool {
        reach == nil && source != "imessage" && !isFlagged && [.off, .waitingOnUser].contains(integration?.state)
    }

    /// What needs him first, then the rest in Life's order.
    static func sorted(_ networks: [MessagingNetwork]) -> [MessagingNetwork] {
        let held = networks.filter { !$0.isOffered }
        return held.filter(\.isFlagged) + held.filter { !$0.isFlagged }
    }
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
            network.messagesOn = MessageNotificationsState.isOn(for: network.source, in: settings.value)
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

/// His messaging networks: what needs him first, each opening its choices, then the ones he could add.
struct MessagingNetworksPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let networks = life.messagingNetworks
        let isRead = messaging.list.read.value != nil && integrations.value != nil
        let hasConnected = !MessagingNetwork.sorted(networks).isEmpty
        SettingsPageScaffold(
            title: "Messaging networks",
            question: isRead && !networks.isEmpty && networks.allSatisfy(\.isOffered) ? "Choose your first one." : nil,
            ask: .home
        ) {
            MessagingOutOfReach()
            if hasConnected {
                SettingsRowButton(
                    title: "Message notifications",
                    detail: MessageNotificationsState.summary(networks: networks, in: settings.value),
                    zooming: { door.openSettings(.messageNotifications, zoom: .from($0)) }
                )
            }
            if networks.isEmpty {
                if messaging.list.read.value == nil {
                    ReadWait(state: messaging.list.read)
                } else if integrations.value == nil {
                    ReadWait(state: integrations[""])
                } else {
                    Text("Your computer can’t add one yet.").font(.titleLight).foregroundStyle(Palette.muted)
                }
            }
            NetworkList(
                networks: networks, isOutOfReach: life.isOutOfReach,
                hasPIN: { life.signInCard(for: $0)?.signInPINRef(for: $0) != nil },
                open: { door.openSettings(.messagingNetwork($0.source), zoom: .system) }, signIn: signIn)
            SkipSetupStep(place: .page(.messagingNetworks))
        }
        .refreshes { await life.refreshNetworks() }
        .task { await life.refreshNetworks() }
    }

    private func signIn(_ network: MessagingNetwork) {
        if let ref = life.signInCard(for: network.source)?.signInPINRef(for: network.source) {
            door.openAsk(.ref(ref), zoom: .system)
        } else {
            door.open(.settings(.phoneSheet(.signIn(source: network.source, label: network.label))), zoom: .system)
        }
    }
}

private struct NetworkList: View {
    let networks: [MessagingNetwork]
    var isOutOfReach = false
    /// Its app waits for a PIN Life already has.
    var hasPIN: (String) -> Bool = { _ in false }
    let open: (MessagingNetwork) -> Void
    let signIn: (MessagingNetwork) -> Void
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let held = MessagingNetwork.sorted(networks)
        let offered = networks.filter(\.isOffered)
        ForEach(held, content: row)
        if !offered.isEmpty {
            if !held.isEmpty { SettingsGroupTitle(title: "Add another") }
            let columns = Array(
                repeating: GridItem(.flexible(), spacing: Metrics.Spacing.s, alignment: .top),
                count: size.isAccessibilitySize ? 2 : 4)
            LazyVGrid(columns: columns, spacing: Metrics.Spacing.l) { ForEach(offered, content: tile) }
                .padding(.top, Metrics.Spacing.s)
        }
    }

    private func row(_ network: MessagingNetwork) -> some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        let canSignIn = network.isFlagged && network.canSignInHere
        return layout {
            Button {
                open(network)
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    ProductTile(
                        product: KnownProduct(id: network.source), name: network.label,
                        size: Metrics.Settings.networkTile, appearance: network.integration?.appearance)
                    SettingsRowWords(title: network.label, detail: network.detail, isFlagged: network.isFlagged)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if network.connection == MessagingNetwork.signedIn {
                        Glyph(.tick).foregroundStyle(Palette.ok)
                    } else if !canSignIn {
                        RowValue()
                    }
                }
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            .accessibilityElement(children: .combine)
            if canSignIn {
                Button(hasPIN(network.source) ? PhoneCopy.showSignInPIN : "Sign in") { signIn(network) }
                    .buttonStyle(.pill(.filled, size: .compact)).fixedSize()
                    .disabled(isOutOfReach)
                    .accessibilityLabel(
                        hasPIN(network.source)
                            ? "\(PhoneCopy.showSignInPIN), \(network.label)" : "Sign in to \(network.label)"
                    )
                    .accessibilityIdentifier(AID.reconnectNetwork(network.source))
            }
        }
        .frame(minHeight: Metrics.Settings.networkRow)
    }

    /// One he doesn't have: signed in to here where the phone can, else its page says what the computer needs.
    private func tile(_ network: MessagingNetwork) -> some View {
        Button {
            if network.canSignInHere { signIn(network) } else { open(network) }
        } label: {
            VStack(spacing: Metrics.Spacing.s) {
                ProductTile(
                    product: KnownProduct(id: network.source), name: network.label, size: Metrics.Settings.networkAdd,
                    appearance: network.integration?.appearance)
                Text(network.label).font(.heading).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        .disabled(isOutOfReach && network.canSignInHere)
        .accessibilityLabel("Add \(network.label)")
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
    @State private var zoomScope = UUID()
    @State private var pendingMessagesOn: Bool?
    @State private var messagesFailure: String?
    @State private var messagesPicks = 0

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
                    if network.integration?.canRemove == true {
                        Button {
                            door.open(
                                .settings(.phoneSheet(.removeNetwork(source: source, label: network.label))),
                                zoom: .system)
                        } label: {
                            Text("Remove \(network.label)")
                                .font(.bodyStrong)
                                .foregroundStyle(Palette.flag)
                                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .disabled(life.isOutOfReach)
                        .accessibilityIdentifier("settings.network.remove.\(source)")
                    }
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
                        let pinID = zoomID(zoomScope, "signInPIN")
                        GlassKey(title: PhoneCopy.showSignInPIN, isDisabled: life.isOutOfReach) {
                            door.openAsk(.ref(ref), zoom: .from(pinID))
                        }
                        .pageZoomSource(pinID)
                    } else {
                        let signInID = zoomID(zoomScope, "signIn")
                        GlassKey(
                            title: network.isOffered ? "Connect" : "Sign in",
                            isDisabled: life.isOutOfReach
                        ) {
                            door.open(
                                .settings(.phoneSheet(.signIn(source: source, label: network.label))),
                                zoom: .from(signInID))
                        }
                        .pageZoomSource(signInID)
                        .accessibilityIdentifier(AID.reconnectNetwork(source))
                    }
                }
            }
            if let note = network.reach?.settingsNote(in: network.integration) {
                Text(note.text).font(.line).foregroundStyle(note.isFlagged ? Palette.flag : Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // None where this phone signs in: both would be one choice said twice.
            if !network.canSignInHere, let step = settings.value?.macStep("network:\(source)") {
                ComputerStepRow(step: step)
            }
        }
    }

    @ViewBuilder private func choices(_ reach: ListedReach, notify: ChatNotify) -> some View {
        let isMessagesOn = pendingMessagesOn ?? MessageNotificationsState.isOn(for: source, in: settings.value)
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            SettingsGroupTitle(title: "Notifications")
            SettingsSwitchLine(
                title: "New messages",
                detail: isMessagesOn
                    ? "Life notifies you of \(reach.label) messages"
                    : "Life doesn’t notify you of \(reach.label) messages",
                isOn: isMessagesOn,
                failure: messagesFailure
            ) { turnOn in
                saveMessagesOn(turnOn)
            }
            Text("Drafts").font(.rowTitle).foregroundStyle(Palette.fg).padding(.top, Metrics.Spacing.s)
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
        .onChange(of: MessageNotificationsState.isOn(for: source, in: settings.value)) { _, now in
            if now == pendingMessagesOn { pendingMessagesOn = nil }
        }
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

    private func saveMessagesOn(_ turnOn: Bool) {
        guard let setting = settings.value?.setting(SettingsMap.messageNotifications) else { return }
        pendingMessagesOn = turnOn
        messagesFailure = nil
        messagesPicks += 1
        let mine = messagesPicks
        Task {
            let save = await life.changeSetting(setting, confirmed: false) { held in
                held.with(part: source, .bool(turnOn))
            }
            guard mine == messagesPicks else { return }
            pendingMessagesOn = nil
            messagesFailure = save.refusal
        }
    }
}

#if DEBUG
    enum NetworkSample {
        static let reaches: [ListedReach] = CatalogView.fixture(
            #"[{"source":"whatsapp","label":"WhatsApp","unread":2,"state":"ready","notify":"on","signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":true,"typing":true}},{"source":"telegram","label":"Telegram","unread":0,"state":"signed_out","notify":"quiet","signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":true,"typing":true}},{"source":"imessage","label":"iMessage","unread":0,"state":"ready","reads":true,"notify":"quiet","signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":false,"typing":false}}]"#
        )

        static func integration(_ source: String, _ name: String, _ more: String) -> Integration {
            CatalogView.fixture(
                #"{"id":"network:\#(source)","name":"\#(name)","icon":"\#(source)","privacy":"","group":"messaging","requirements":[],\#(more)}"#
            )
        }

        static let offered = ["line", "instagram", "messenger", "linkedin"].map { source in
            let name = NetworkName.name(source)
            return MessagingNetwork(
                source: source, label: name,
                integration: integration(source, name, #""state":"off","setup":"offered","canAddFromPhone":true"#))
        }

        /// Signed out twice: LINE signs in here, Telegram's keys are the computer's.
        static let held: [MessagingNetwork] =
            MessagingNetwork.all(reaches: reaches, integrations: nil) + [
                MessagingNetwork(
                    source: "line", label: NetworkName.name("line"),
                    integration: integration(
                        "line", NetworkName.name("line"),
                        #""state":"waiting_on_user","needsSignIn":true,"canReconnectFromPhone":true"#))
            ]

        static func page(_ networks: [MessagingNetwork]) -> some View {
            SettingsPageScaffold(title: "Messaging networks") {
                NetworkList(networks: networks, open: { _ in /* made up */ }, signIn: { _ in /* made up */ })
            }
            .areaPreview()
        }
    }

    #Preview("Networks: signed out first, then the ones to add") {
        NetworkSample.page(NetworkSample.held + NetworkSample.offered.dropFirst())
    }
    #Preview("Networks: signed out, dark") { NetworkSample.page(NetworkSample.held).preferredColorScheme(.dark) }
    #Preview("Networks: none yet") { NetworkSample.page(NetworkSample.offered) }
    #Preview("Networks: largest text") {
        NetworkSample.page(NetworkSample.held + NetworkSample.offered.dropFirst()).dynamicTypeSize(.accessibility5)
    }
#endif
