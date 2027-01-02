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
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    func body(content: Content) -> some View {
        content.chatPageHead(head, zoomFrom: zoomID(zoomScope, "chatHead"))
    }

    private var head: ChatPageHead {
        let page = messaging.page(target)
        let party = page.read.value?.chat.personNotify?.person ?? target.person
        let source = zoomID(zoomScope, "chatHead")
        let tap: () -> Void = {
            door.open(messaging.chatHeaderDestination(for: target, fallbackName: name), zoom: .from(source))
        }
        guard let chat = page.read.value?.chat else {
            guard let row = messaging.heldRow(target) else {
                return ChatPageHead(avatar: ChatFace(name: name ?? ""), subline: "", hasPage: party != nil, tap: tap)
            }
            return ChatPageHead(
                avatar: row.face,
                subline: chatSublineOf(networks: row.networks, isGroup: row.isGroup, members: row.members),
                opens: row.networkOpens, hasPage: party != nil, tap: tap)
        }
        return ChatPageHead(
            avatar: chat.face,
            subline: chat.subline, memberNames: chat.memberNames ?? [],
            isTyping: !page.typing.isEmpty, typingNames: page.typing, opens: chat.networkOpens,
            hasPage: party != nil, tap: tap)
    }
}

extension MessagingStore {
    /// The profile or chat-info route for a chat header tap or desktop context pane.
    func chatHeaderDestination(for target: ChatPageTarget, fallbackName: String?) -> OutsideThread {
        let chat = page(target).read.value?.chat
        guard let party = chat?.personNotify?.person ?? target.person else {
            return .messaging(.chatInfo(target))
        }
        let known = chat?.name ?? heldRow(target)?.name ?? fallbackName
        return .profile(ProfilePresentation(ref: party, name: known, chat: target))
    }
}
