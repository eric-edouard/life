import SwiftUI

/// His archived chats (`.archivedChats`, pushed on Messaging from "Archived (N)"): the same list over
/// `read_chat_list {archived: true}` under Messaging's network filter (its N counted the same way), with no filter bar
/// and no "Archived" row of its own; Unarchive takes a chat back.
struct ArchivedChats: View {
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        ChatListScreen(list: messaging.archived)
            .navigationTitle("Archived")
            .navigationBarTitleDisplayMode(.inline)
            .task { await messaging.archived.filter(messaging.list.sources) }
    }
}
