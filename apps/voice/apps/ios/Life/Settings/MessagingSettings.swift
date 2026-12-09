import LifeConnector
import SwiftUI

/// Settings → Messaging: how the chat list shows his chats ("Show chats by", `messaging_rows`), kept on the phone. Both
/// lists read again in the new shape; an open chat page stays.
struct MessagingSettings: View {
    @AppStorage(MessagingRows.key) private var rows = MessagingRows.chat
    @Environment(LifeStore.self) private var life

    var body: some View {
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
