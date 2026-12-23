import LifeWire
import LifeUI
import SwiftUI
import UIKit

// Messaging's pieces (spec §10.2, §10.4): a chat list's row and filter, a chat page's head and the lines between its
// bubbles. They take plain values; the screens map Kit's chat models onto them. Bubbles are `MessageBubble` (LifeUI),
// coloured by the network's `ChatLook`; nothing here writes a colour of its own.

/// Someone a chat row or a chat's head shows: the name their initial comes from, and their picture's id when Life has
/// one. What they are shapes it; nil: a group, or no one known.
struct ChatFace: Hashable {
    let name: String
    let kind: Party.Kind?
    var pictureID: String?

    init(name: String, kind: Party.Kind?, pictureID: String? = nil) {
        (self.name, self.kind, self.pictureID) = (name, kind, pictureID)
    }
    init(_ party: Party) { (name, kind, pictureID) = (party.name, party.kind, party.picture?.id) }

    func drawn(size: CGFloat) -> Face { Face(name: name, kind: kind, pictureID: pictureID, size: size) }

    /// A chat's faces: its own picture, a group's members stacked (with how many more), or its name's initial in its
    /// hue (none for a bare number, which shows the no-one mark). `kind`: a 1:1's party's; Life sends no kind for a group.
    static func of(_ picture: ChatPicture?, name: String, kind: Party.Kind?) -> (faces: [ChatFace], more: Int) {
        switch picture {
        case .one(let id): ([ChatFace(name: name, kind: kind, pictureID: id)], 0)
        case .stack(let ids, let more): (ids.map { ChatFace(name: name, kind: nil, pictureID: $0) }, more)
        case nil: (name.contains(where: \.isLetter) ? [ChatFace(name: name, kind: kind)] : [], 0)
        }
    }
}

extension View {
    /// Cuts out, with a thin gap, the face of the same size (`kind`'s shape) that sits `offset` from this one: overlapping faces part
    /// without a stroke (the no-borders rule). Nil cuts nothing.
    func cutUnder(_ kind: Party.Kind?, size: CGFloat, at offset: CGSize?) -> some View {
        mask {
            Rectangle().overlay {
                if let offset {
                    Face.outline(kind, size: size * 1.16).frame(width: size * 1.16, height: size * 1.16).offset(offset)
                        .blendMode(.destinationOut)
                }
            }
            .compositingGroup()
        }
    }
}

extension View {
    /// A chat page under its head.
    func chatPageHead(_ head: ChatPageHead) -> some View { modifier(ChatPageBar(head: head)) }
}

extension View {
    /// A bubble with its reactions over its bottom edge, the room under it kept: they read as the bubble's, not a
    /// message of their own.
    func reactions(_ reactions: [ReactionPills.Reaction], isOnMine: Bool = false) -> some View {
        VStack(alignment: isOnMine ? .trailing : .leading, spacing: Metrics.Spacing.zero) {
            self
            ReactionPills(reactions: reactions, isOnMine: isOnMine)
                // Over the bubble's edge, and clear of the message under it.
                .padding(.top, -Metrics.Spacing.compact).padding(.bottom, Metrics.Spacing.xs)
                .appears(
                    .scale(scale: 0.3, anchor: isOnMine ? .topTrailing : .topLeading).combined(with: .opacity)
                        .animation(Motion.react)
                )
                .opensRoom(!reactions.isEmpty)
        }
    }
}
