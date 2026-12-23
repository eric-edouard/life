import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The chats he keeps out of his list, one filter each, in his words.
struct ChatFiltersPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door

    private var list: ChatListStore { messaging.list }

    var body: some View {
        SettingsPageScaffold(title: "Chat filters", question: "Which chats stay out of your list?", ask: .home) {
            MessagingOutOfReach()
            if let filters = list.read.value?.filters {
                ChatFilterRows(
                    filters: filters.map { ($0, list.isOn($0)) }, isOutOfReach: life.isOutOfReach
                ) { door.openSettings(.chatFilter(id: $0)) }
            } else if !life.isOutOfReach {
                ReadWait(state: list.read)
            }
        }
        .task { await list.refresh() }
    }
}

private struct ChatFilterRows: View {
    let filters: [(filter: ListedChatFilter, isOn: Bool)]
    var isOutOfReach = false
    /// Nil opens a new one.
    let open: (String?) -> Void

    var body: some View {
        if filters.isEmpty {
            Text("None yet. Every chat is in your list.").font(.titleLight).foregroundStyle(Palette.muted)
                .padding(.bottom, Metrics.Spacing.l)
        }
        ForEach(filters, id: \.filter.id) { item in
            SettingsRowButton(
                title: item.filter.words, detail: Self.detail(item.filter, isOn: item.isOn),
                id: AID.chatFilter(item.filter.id)
            ) { open(item.filter.id) }
        }
        Button(ChatFilterWords.add) { open(nil) }.buttonStyle(.pill(.quiet)).disabled(isOutOfReach)
            .accessibilityIdentifier(AID.chatFilter(nil))
            .padding(.top, Metrics.Spacing.s)
        SettingsAside(text: "These chats move to Archived in Life only.")
    }

    private static func detail(_ filter: ListedChatFilter, isOn: Bool) -> String {
        guard isOn else { return "Off" }
        if filter.caught == 0 { return filter.toRead > 0 ? "None kept out yet" : "No chats kept out" }
        return "\(ChatFilterWords.chats(filter.caught)) kept out"
    }
}

#if DEBUG
    #Preview("Chat filters: some, long, none") {
        let filters: [ListedChatFilter] = CatalogView.fixture(
            #"[{"id":"a","on":true,"words":"Football groups","caught":2,"toRead":0},{"id":"b","on":false,"words":"Delivery updates","caught":4,"toRead":0},{"id":"c","on":true,"words":"Any group where people only send good morning pictures and nobody asks me anything","caught":0,"toRead":12}]"#
        )
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                ChatFilterRows(filters: filters.map { ($0, $0.on) }) { _ in /* made up */ }
                ChatFilterRows(filters: []) { _ in /* made up */ }
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
