import LifeMessaging
import LifeWire
import SwiftUI

/// A chat page's head over its page: from its read, or before it from the row that opened it, so it never loses its
/// face and network.
struct ChatPageHeading: ViewModifier {
    let target: ChatPageTarget
    /// The name its row showed, for a chat no list holds.
    var name: String?
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door

    func body(content: Content) -> some View { content.chatPageHead(head) }

    private var head: ChatPageHead {
        let page = messaging.page(target)
        let openInfo: () -> Void = { door.open(.chatInfo(target)) }
        guard let chat = page.read.value?.chat else {
            guard let row = messaging.heldRow(target) else {
                return ChatPageHead(faces: [], name: name ?? "", subline: "", openInfo: openInfo)
            }
            return ChatPageHead(
                faces: ChatFace.of(row.picture, name: row.name, kind: row.partyKind).faces, name: row.name,
                subline: chatSublineOf(networks: row.networks, isGroup: row.isGroup, members: row.members),
                opens: row.networkOpens, openInfo: openInfo)
        }
        return ChatPageHead(
            faces: ChatFace.of(chat.picture, name: chat.name, kind: chat.partyKind).faces, name: chat.name,
            subline: chat.subline,
            isTyping: !page.typing.isEmpty, typingNames: chat.isGroup ? page.typing : [], opens: chat.networkOpens,
            openInfo: openInfo)
    }
}
