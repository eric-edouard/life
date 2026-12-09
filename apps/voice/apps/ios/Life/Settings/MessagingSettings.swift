import LifeConnector
import LifeUI
import SwiftUI

/// Settings → Messaging (§8.3): how the chat list shows his chats ("Show chats by", `messaging_rows`, kept on the
/// phone; both lists read again in the new shape, an open chat page stays), then each network Life reads (the chat
/// list's `networkReach`): its draft notifications (On, Quiet, Off: `change_chat_marks {source, notify}`) and his two
/// signals, "Send read receipts" and "Show when you're typing" (`change_setting {messaging}`), each drawn only where
/// the network carries it. Every network row acts at once and goes back if Life refuses; out of reach they show at 40%,
/// off, with why in their hint.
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
        if let held = list.read.value?.networkReach {
            if held.isEmpty {
                Text("Connect your chats on your Mac to choose how each one notifies.").font(.line)
                    .foregroundStyle(Palette.muted).padding(.horizontal, Metrics.Spacing.l)
            }
            ForEach(held, id: \.source) { network($0) }
        } else if case .failed(let why) = list.read.phase, !life.isOutOfReach {
            Text("Life couldn't read your networks: \(why)").font(.line).foregroundStyle(Palette.muted)
                .padding(.horizontal, Metrics.Spacing.l)
        } else if life.isOutOfReach {
            Text(OutOfReachNotice.of(isOffline: life.isOffline).messagingWords).font(.line)
                .foregroundStyle(Palette.muted).padding(.horizontal, Metrics.Spacing.l)
        } else {
            Spinner().frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.l)
        }
    }

    private func network(_ network: ListedReach) -> some View {
        let notify = list.notify(of: .source(network.source), read: network.notify) ?? .on
        let isActable = !life.isOutOfReach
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
                    note: notify.note
                ) { title in
                    guard let picked = ChatNotify.levels.first(where: { $0.title == title }), picked != notify else {
                        return
                    }
                    Task { await list.notify(picked, for: .source(network.source)) }
                }
                ForEach(ChatSignal.allCases.filter { network.takes[$0] }, id: \.self) { signal in
                    SettingSwitchRow(title: signal.title, isOn: list.isOn(signal, in: network)) { isOn in
                        Task { await list.changeSignal(signal, on: isOn, source: network.source) }
                    }
                }
            }
            .disabled(!isActable)
            .opacity(isActable ? 1 : Metrics.Opacity.faded)
            .accessibilityHint(isActable ? "" : OutOfReachNotice.of(isOffline: life.isOffline).messagingWords)
            if let failure = failure(of: network.source) {
                TapLine(state: .refused("Not saved: \(failure)")).padding(.horizontal, Metrics.Spacing.l)
                    .transition(Motion.appears)
            }
        }
        .motion(Motion.standard, value: failure(of: network.source))
    }

    /// Why his newest tap on this network's rows was refused, while it shows.
    private func failure(of source: String) -> String? {
        let keys = [ChatMarkKey.notify(.source(source))] + ChatSignal.allCases.map { .signal(source, $0) }
        for key in keys {
            if case .failed(let failure, _) = list.markRuns[key] { return failure.reason }
        }
        return nil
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
        case .typing: "Show when you're typing"
        }
    }
}
