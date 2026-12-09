import LifeConnector
import LifeUI
import SwiftUI

/// Settings → Messaging (§8.3): how the chat list shows his chats ("Show chats by", `messaging_rows`, kept on the
/// phone; both lists read again in the new shape, an open chat page stays), then each network Life reads (the chat
/// list's `networkReach`): its draft notifications (On, Quiet, Off: `change_chat_marks {source, notify}`) and his two
/// signals, "Send read receipts" and "Show when you’re typing" (`change_setting` of `messaging.<signal>`), each drawn only where
/// the network carries it. Every network row acts at once, its tick only once Life saved the value shown, and goes back
/// with "Not saved" under it if Life refuses; out of reach the last read rows show off, their words faded, under
/// Messaging's out-of-reach notice.
struct MessagingSettings: View {
    @AppStorage(MessagingRows.key) private var rows = MessagingRows.chat
    @Environment(LifeStore.self) private var life

    private var list: ChatListStore { life.messaging.list }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            SettingsBlock {
                SettingValueRow(
                    title: "Show chats by", choices: MessagingRows.allCases.map(\.title), selection: rows.title,
                    note: rows.note
                ) { title in
                    guard let picked = MessagingRows.allCases.first(where: { $0.title == title }), picked != rows else {
                        return
                    }
                    rows = picked
                    Task { await life.messaging.show(by: picked) }
                }
            }
            networks
        }
        .motion(Motion.standard, value: list.read.value?.networkReach.map(\.source))
        // Settings may open before Messaging: its networks are the list's, read here once if none is held.
        .task { if list.read.value == nil { await list.refresh() } }
    }

    @ViewBuilder private var networks: some View {
        MessagingOutOfReach()
        if let held = list.read.value?.networkReach {
            if held.isEmpty {
                Text("Connect your chats on your Mac to choose how each one notifies.").font(.line)
                    .foregroundStyle(Palette.muted).padding(.horizontal, Metrics.Spacing.l)
            }
            ForEach(held, id: \.source) { network($0) }
        } else if life.isOutOfReach {
            // Nothing read yet: the notice above says why, this what waits on it.
            Text(life.isOffline ? "Each network’s choices show when you’re online" : "Each network’s choices show when your computer answers")
                .font(.line).foregroundStyle(Palette.muted).padding(.horizontal, Metrics.Spacing.l)
        } else if case .failed(let why) = list.read.phase {
            Text("Life couldn’t read your networks: \(why)").font(.line).foregroundStyle(Palette.muted)
                .padding(.horizontal, Metrics.Spacing.l)
        } else {
            Spinner().frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.l)
        }
    }

    /// A network's card: its draft notifications and the signals it takes, each with its tick once Life saved it and,
    /// under it, why Life refused it. Out of reach the last read shows, off: only its words fade.
    private func network(_ network: ListedReach) -> some View {
        let notify = list.notify(of: .source(network.source), read: network.notify) ?? .on
        let notifyKey = ChatMarkKey.notify(.source(network.source))
        let signals = ChatSignal.allCases.filter { network.takes[$0] }
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.xs) {
                NetworkMark(network: network.source)
                Caps(network.label)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            SettingsBlock {
                SettingValueRow(
                    title: "Draft notifications", choices: ChatNotify.levels.map(\.title), selection: notify.title,
                    isTicked: list.isSaved(notifyKey), note: notify.note
                ) { title in
                    guard let picked = ChatNotify.levels.first(where: { $0.title == title }), picked != notify else {
                        return
                    }
                    Task { await list.notify(picked, for: .source(network.source)) }
                }
                refusal(notifyKey)
                ForEach(signals, id: \.self) { signal in
                    let key = ChatMarkKey.signal(network.source, signal)
                    SettingSwitchRow(
                        title: signal.title, isOn: list.isOn(signal, in: network), isTicked: list.isSaved(key)
                    ) { isOn in
                        Task { await list.changeSignal(signal, on: isOn, source: network.source) }
                    }
                    refusal(key)
                }
                if signals.isEmpty {
                    Text("\(network.label) doesn’t let Life set read receipts or typing").font(.line)
                        .foregroundStyle(Palette.muted).padding(.bottom, Metrics.Spacing.m)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .disabled(life.isOutOfReach)
            .accessibilityHint(life.isOutOfReach ? OutOfReachNotice.of(isOffline: life.isOffline).messagingWords : "")
        }
    }

    /// Why Life refused his newest write under `key`, under its row while it shows.
    @ViewBuilder private func refusal(_ key: ChatMarkKey) -> some View {
        if case .failed(let failure, _) = list.markRuns[key] {
            TapLine(state: .refused("Not saved: \(failure.reason)")).padding(.bottom, Metrics.Spacing.m)
                .frame(maxWidth: .infinity, alignment: .leading).transition(Motion.appears)
        }
    }
}

extension MessagingRows {
    /// Its choice in "Show chats by".
    var title: String {
        switch self {
        case .chat: "Chat"
        case .person: "Person"
        }
    }

    /// What it does, under the choice.
    var note: String {
        switch self {
        case .chat: "One row per chat"
        case .person: "One row per person: their WhatsApp, Telegram and iMessage chats in one"
        }
    }
}

extension ChatNotify {
    /// The levels he picks from, in order.
    static let levels: [ChatNotify] = [.on, .quiet, .off]

    /// Its name in a choice.
    var title: String {
        switch self {
        case .on, .unknown: "On"
        case .quiet: "Quiet"
        case .off: "Off"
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
