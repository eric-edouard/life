import LifeMessaging
import LifeWire
import SwiftUI

/// A chat page's head over its page: from its read, or before it from the row that opened it, so it never loses its
/// face and network. A tap opens who he is talking to, a person or an organization; a group, or someone Life doesn't
/// know, has no page of its own, so its chat's info opens.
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
        let party = page.read.value?.chat.personNotify?.person ?? target.person
        let tap: () -> Void = {
            guard let party else { return door.open(.chatInfo(target)) }
            let known = page.read.value?.chat.name ?? messaging.heldRow(target)?.name ?? name
            door.open(.profile(ProfilePresentation(ref: party, name: known, chat: target)))
        }
        guard let chat = page.read.value?.chat else {
            guard let row = messaging.heldRow(target) else {
                return ChatPageHead(faces: [], name: name ?? "", subline: "", hasPage: party != nil, tap: tap)
            }
            return ChatPageHead(
                faces: ChatFace.of(row.picture?.headerPicture, name: row.name, kind: row.partyKind).faces,
                name: row.name,
                subline: chatSublineOf(networks: row.networks, isGroup: row.isGroup, members: row.members),
                isGroup: row.isGroup, opens: row.networkOpens, hasPage: party != nil, tap: tap)
        }
        return ChatPageHead(
            faces: ChatFace.of(chat.picture?.headerPicture, name: chat.name, kind: chat.partyKind).faces,
            name: chat.name,
            subline: chat.subline, isGroup: chat.isGroup, memberNames: chat.memberNames ?? [],
            isTyping: !page.typing.isEmpty, typingNames: chat.isGroup ? page.typing : [], opens: chat.networkOpens,
            hasPage: party != nil, tap: tap)
    }
}
