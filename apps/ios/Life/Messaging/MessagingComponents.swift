import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

// Messaging's pieces (spec §10.2, §10.4): a chat list's row and filter, a chat page's head and the lines between its
// bubbles. They take plain values; the screens map Kit's chat models onto them. Bubbles are `MessageBubble` (LifeUI),
// coloured by the network's `ChatLook`; nothing here writes a colour of its own.

/// Someone a chat row or a chat's head shows: the name their initial comes from, and their picture's id when Life has
/// one.
struct ChatFace: Hashable {
    let name: String
    var pictureID: String?

    init(name: String, pictureID: String? = nil) { (self.name, self.pictureID) = (name, pictureID) }
    init(_ party: Party) { (name, pictureID) = (party.name, party.picture?.id) }

    /// A chat's faces: its own picture, a group's members stacked (with how many more), or its name's initial in its
    /// hue (none for a bare number, which shows the no-one mark).
    static func of(_ picture: ChatPicture?, name: String) -> (faces: [ChatFace], more: Int) {
        switch picture {
        case .one(let id): ([ChatFace(name: name, pictureID: id)], 0)
        case .stack(let ids, let more): (ids.map { ChatFace(name: name, pictureID: $0) }, more)
        case nil: (name.contains(where: \.isLetter) ? [ChatFace(name: name)] : [], 0)
        }
    }
}

extension View {
    /// Cuts out, with a thin gap, the disc of the same size that sits `offset` from this one: overlapping faces part
    /// without a stroke (the no-borders rule). Nil cuts nothing.
    func cutUnder(size: CGFloat, at offset: CGSize?) -> some View {
        mask {
            Rectangle().overlay {
                if let offset {
                    Circle().frame(width: size * 1.16, height: size * 1.16).offset(offset).blendMode(.destinationOut)
                }
            }
            .compositingGroup()
        }
    }
}

extension View {
    /// A chat page under its head: the head in the bar's leading slot, its open link the first line under the bar,
    /// 24 pt above the messages. Never in the bar itself: what reaches past the bar's frame takes no taps. `pictures`:
    /// where the head's faces read, when not the page's (a group's own picture).
    func chatPageHead(_ head: ChatPageHead, pictures: PictureCache? = nil) -> some View {
        toolbar {
            ToolbarItem(placement: .topBarLeading) {
                if let pictures { head.environment(\.facePictures, pictures.images) } else { head }
            }
            .sharedBackgroundVisibility(.hidden)
        }
        .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
            if let open = head.open {
                ChatOpenLink(open: open)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, Metrics.Spacing.l)
                    .padding(.top, Metrics.Spacing.s).padding(.bottom, Metrics.Spacing.xl)
                    .background(Palette.bg)
            }
        }
    }
}

extension View {
    /// A bubble with its reactions over its bottom edge, the room under it kept: they read as the bubble's, not a
    /// message of their own.
    func reactions(_ reactions: [ReactionPills.Reaction], isOnMine: Bool = false) -> some View {
        VStack(alignment: isOnMine ? .trailing : .leading, spacing: -Metrics.Spacing.s) {
            self
            if !reactions.isEmpty { ReactionPills(reactions: reactions, isOnMine: isOnMine) }
        }
        // Clear of the message under it.
        .padding(.bottom, reactions.isEmpty ? Metrics.Spacing.zero : Metrics.Spacing.xs)
    }
}

extension Glass {
    /// Glass over a chat's messages (its chips, its translation row, its day pill): tinted with the page, so a photo
    /// or sticker under it never shows through as a blob or swallows its words.
    static var overContent: Glass { .regular.tint(Palette.bg.opacity(Metrics.Opacity.notSent)) }
}
