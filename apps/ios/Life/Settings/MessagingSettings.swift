import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// Available before the chat list loads, including networks with no chats yet.
struct MessagingSignIns: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life

    var body: some View {
        let signIns = (life.integrations.value?.phoneSignIns ?? []).filter { !$0.needsFullDiskAccess }
        if !signIns.isEmpty {
            SettingsBlock {
                ForEach(signIns) { integration in
                    if let source = integration.network {
                        if let ref = life.signInCard(for: source)?.signInPINRef(for: source) {
                            Button {
                                door.openSignInCard(ref)
                            } label: {
                                Row(
                                    title: "Sign in to \(integration.name)", detail: "Waiting for confirmation",
                                    isInList: true
                                ) {
                                    RowValue(text: PhoneCopy.showSignInPIN)
                                }
                            }
                            .buttonStyle(.plain)
                        } else {
                            reconnectRow(source: source, integration: integration)
                        }
                    }
                }
            }
            .disabled(life.isOutOfReach)
        }
    }

    private func reconnectRow(source: String, integration: Integration) -> some View {
        let label = integration.name
        return NavigationLink(value: SettingsPath.reconnectNetwork(source: source, label: label)) {
            Row(
                title: "Sign in to \(label)", detail: source == "whatsapp" ? "To send from Life" : "On this phone",
                isInList: true
            ) {
                RowValue(text: integration.needsSignIn == true ? PhoneCopy.reconnect : "Connect")
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(AID.reconnectNetwork(source))
    }
}

/// Settings → Messaging's networks (§8.3), under the section's own rows from `read_settings` ("Show chats by",
/// `phone.messagingRows`, carried out by `PhoneSettings`): first "Keep out of my list", a row per chat
/// filter and "Add a filter" (`ChatFilterPage`, the list's `filters`); then each network Life reads (the chat list's `networkReach`):
/// its draft notifications (On, Quiet, Off: `change_local_chat_state {source, notify}`) and his two signals, "Send read
/// receipts" and "Show when you’re typing" (`change_setting` of `messaging.<signal>`), each drawn only
/// where the network carries it. Every network row acts at once, its tick only once Life saved the value shown, and goes back
/// with "Not saved" under it if Life refuses; out of reach Messaging's out-of-reach notice heads the screen and the
/// last read network cards show off, each faded as one.
struct MessagingSettings: View {
    /// The `read_settings` section it draws under.
    static let section = "messaging"

    @Environment(LifeStore.self) private var life

    private var list: ChatListStore { life.messaging.list }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) { networks }
            .motion(Motion.standard, value: list.read.value?.networkReach.map(\.source))
            // Refresh both network reach and integrations on open so progress and recovery stay current.
            .task {
                async let chats: Void = list.refresh()
                async let integrations: Void = life.refreshIntegrations()
                _ = await (chats, integrations)
            }
    }

    @ViewBuilder private var networks: some View {
        if let held = list.read.value?.networkReach {
            if held.isEmpty && life.integrations.value?.phoneSignIns.isEmpty == true {
                SettingsNote(text: "Once you connect a network, you can choose how it notifies you.").padding(
                    .horizontal, Metrics.Spacing.l)
            }
            if !held.isEmpty { filters }
            ForEach(held, id: \.source) { network($0) }
        } else if life.isOutOfReach {
            // Nothing read yet: the notice above says why, this what waits on it.
            SettingsNote(
                text:
                    life.isOffline
                    ? "Each network’s choices show when you’re online"
                    : "Each network’s choices show when your computer answers"
            )
            .padding(.horizontal, Metrics.Spacing.l)
        } else if case .failed(let why) = list.read.phase {
            SettingsNote(text: "Life couldn’t read your networks: \(why)")
                .padding(.horizontal, Metrics.Spacing.l)
        } else {
            Spinner().frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.l)
        }
    }

    /// "Keep out of my list": a row per chat filter, its words and what it does now, each opening its page, then "Add a filter".
    private var filters: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps("Keep out of my list")
                .padding(.horizontal, Metrics.Spacing.l)
                .accessibilityAddTraits(.isHeader)
            SettingsBlock {
                ForEach(list.read.value?.filters ?? [], id: \.id) { filter in
                    filterRow(
                        filter.words, value: ChatFilterWords.state(of: filter, isOn: list.isOn(filter)), id: filter.id)
                }
                filterRow(ChatFilterWords.add, value: nil, id: nil)
            }
            SettingsNote(text: "Matching chats move to Archived in Life only. Nothing changes in your apps.")
                .padding(.horizontal, Metrics.Spacing.l)
        }
    }

    private func filterRow(_ title: String, value: String?, id: String?) -> some View {
        NavigationLink(value: SettingsPath.chatFilter(id: id)) {
            HStack(spacing: Metrics.Spacing.m) {
                Text(title).font(.rowTitle).foregroundStyle(Palette.fg).multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, Metrics.Spacing.s)
                RowValue(text: value).fixedSize()
            }
            .padding(.vertical, Metrics.Spacing.xs)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(AID.chatFilter(id))
    }

    /// A network's card: draft notifications and the
    /// signals it takes, each with its tick once Life saved it and, under it, why Life refused it. Out of reach the
    /// last read shows, off, the card faded as one.
    private func network(_ network: ListedReach) -> some View {
        let notify: ChatNotify = list.notify(of: .source(network.source), read: network.notify) ?? .on
        let notifyKey = ChatMarkKey.notify(.source(network.source))
        let signals: [ChatSignal] = ChatSignal.allCases.filter { network.takes[$0] }
        let integration = life.integrations.value?.integration("network:\(network.source)")
        let note = network.settingsNote(in: integration)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            networkHeader(network, integration: integration)
            if let note {
                if note.isFlagged {
                    Text(note.text)
                        .font(.line)
                        .foregroundStyle(Palette.flag)
                        .padding(.horizontal, Metrics.Spacing.l)
                } else {
                    SettingsNote(text: note.text)
                        .padding(.horizontal, Metrics.Spacing.l)
                }
            }
            if network.source == "whatsapp", network.reach.reads, let holds = integration?.holds, !holds.isEmpty,
                note?.text != holds
            {
                SettingsNote(text: holds)
                    .padding(.horizontal, Metrics.Spacing.l)
            }
            SettingsBlock {
                SettingValueRow(
                    title: "Draft notifications", choices: ChatNotify.levels.map(\.title), selection: notify.title,
                    isTicked: list.isSaved(notifyKey), note: notify.note, refusal: list.refusal(notifyKey)
                ) { title in
                    guard let picked = ChatNotify.levels.first(where: { $0.title == title }), picked != notify else {
                        return
                    }
                    Task { await list.notify(picked, for: .source(network.source)) }
                }
                signalRows(for: network, signals: signals)
            }
            .disabled(life.isOutOfReach)
            .accessibilityHint(life.isOutOfReach ? OutOfReachNotice.of(isOffline: life.isOffline).messagingWords : "")
        }
    }

    private func networkHeader(_ network: ListedReach, integration: Integration?) -> some View {
        let isFlagged = network.isFlaggedInSettings(in: integration)
        return HStack(spacing: Metrics.Spacing.xs) {
            NetworkMark(network: network.source)
            Caps(network.label)
            Text(network.availability(in: integration)).font(.line).foregroundStyle(
                isFlagged ? Palette.flag : Palette.muted)
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private func signalRows(for network: ListedReach, signals: [ChatSignal]) -> some View {
        ForEach(signals, id: \.self) { signal in
            let key = ChatMarkKey.signal(network.source, signal)
            SettingSwitchRow(
                title: signal.title, isOn: list.isOn(signal, in: network), isTicked: list.isSaved(key),
                refusal: list.refusal(key)
            ) { isOn in
                Task { await list.changeSignal(signal, on: isOn, source: network.source) }
            }
        }
        if signals.isEmpty {
            SettingsNote(text: "\(network.label) has no read receipt or typing settings for Life").padding(
                .bottom, Metrics.Spacing.m
            )
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

extension ChatNotify {
    /// The levels he picks from, in order.
    static let levels: [ChatNotify] = [.on, .quiet, .off]

    /// Its name in a choice.
    var title: String {
        switch self {
        case .on, .unknown: GlanceCopy.on
        case .quiet: GlanceCopy.quiet
        case .off: GlanceCopy.off
        }
    }

    /// What it does, under the choice.
    var note: String {
        switch self {
        case .on, .unknown: "A notification when a draft is ready"
        case .quiet: "Delivered quietly, with no sound"
        case .off: "No notification. Drafts still wait in your inbox"
        }
    }
}

extension ChatSignal {
    /// Its switch's words.
    var title: String {
        switch self {
        case .readReceipts: "Send read receipts"
        case .typing: "Show when you’re typing"
        }
    }
}
