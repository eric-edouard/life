import LifeConnector
import SwiftUI

/// His archived chats (`.archivedChats`, pushed on Messaging from "Archived (N)"): the same list over
/// `read_chat_list {archived: true}`, with no filter and no "Archived" row of its own; Unarchive takes a chat back.
struct ArchivedChats: View {
    @Environment(LifeStore.self) private var life

    var body: some View {
        ChatListScreen(list: life.messaging.archived)
            .navigationTitle("Archived")
            .navigationBarTitleDisplayMode(.inline)
    }
}
