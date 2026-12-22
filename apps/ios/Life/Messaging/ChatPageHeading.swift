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
    @Environment(OutsideThreadDoor.self) private var door

    func body(content: Content) -> some View { content.chatPageHead(head) }

    private var head: ChatPageHead {
        let page = life.messaging.page(target)
        let openInfo: () -> Void = { door.open(.chatInfo(target)) }
        guard let chat = page.read.value?.chat else {
            guard let row = life.messaging.heldRow(target) else {
                return ChatPageHead(faces: [], name: name ?? "", subline: "", openInfo: openInfo)
            }
            let (faces, more) = ChatFace.of(row.picture, name: row.name)
            return ChatPageHead(
                faces: faces, name: row.name,
                subline: chatSublineOf(networks: row.networks, isGroup: row.isGroup, members: row.members),
                networks: row.networks.count > 1 ? row.networks : [], more: more, openInfo: openInfo)
        }
        let (faces, more) = ChatFace.of(chat.picture, name: chat.name)
        return ChatPageHead(
            faces: faces, name: chat.name, subline: chat.subline,
            networks: chat.networks.count > 1 ? chat.networks : [], more: more, isTyping: !page.typing.isEmpty,
            typingNames: chat.isGroup ? page.typing : [], open: chat.open, openInfo: openInfo)
    }
}
