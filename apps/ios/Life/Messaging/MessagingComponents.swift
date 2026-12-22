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

/// A group's faces, overlapping by a quarter, at most `Metrics.Chat.facesShown`, then "+N" for the rest. Each is cut
/// where the next sits, so they part on any page with no ring drawn, and every initial stays whole.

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

/// One chat in the list (§10.2), read as Messages lays it out: the face with its network's mark (a merged row shows two),
/// then the name over the newest message in two muted lines, always two tall so every row keeps one rhythm (or who is
/// typing, or his draft). The trailing column holds the pin and the time over the unread count (or the marked-unread
/// dot), so the eye runs down one edge for what is new and a pinned row reads pinned whatever its unread. Unread shows
/// three ways, together: the name in semibold, the time and the count in `unread` ink (never `ai`: on the list only his
/// draft is indigo). A muted chat's count is grey and its name carries the muted mark. A mark he tapped that Life
/// refused takes the second line, in `flag`.

/// A chat page's head in the navigation bar (§10.4): its face, or a group's faces, beside the name over a subline (the
/// network and who is in it, or "typing…" in `ai`), on the bar's leading edge and fitted to its height, a tap opening the
/// chat's info. On no glass of its own. A merged chat shows its networks' marks in the subline. A page takes it with
/// `chatPageHead(_:)`, which puts its `ChatOpenLink` on the page under the bar, where a tap reaches it.

extension View {
    /// A chat page under its head: the head in the bar's leading slot, its open link the first line under the bar,
    /// 24 pt above the messages. Never in the bar itself: what reaches past the bar's frame takes no taps.
    func chatPageHead(_ head: ChatPageHead) -> some View {
        toolbar {
            ToolbarItem(placement: .topBarLeading) { head }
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

/// The list's filter (§10.2): All, then each network with its unread count, in one row of quiet pills running to the
/// screen's edges; the chosen ones inverted (`on` on `fg`). A tap keeps one network on or off; a long press on a pill
/// (lifting that pill alone), or the accessibility action, offers "Only <network>". An empty selection is All. Whenever
/// the pick or the pills change, the row scrolls just enough to show the first one picked (or back to All), so what is
/// on always shows and a row that fits never moves; a pill VoiceOver reaches scrolls to the middle, whole before it is pressed. The count is unread
/// messages in chats neither muted nor archived.

/// A message's reactions (§10.4), as capsules on its bubble's foot (mirrored on his side): the emoji and how many, on
/// the received bubble's fill, his own on the quiet `tint` with `fg` ink. A bubble takes them with `reactions(_:isOnMine:)`,
/// on its bottom edge as the networks draw them. A tap lists who reacted, read-only; his own on its way shows at half
/// strength until it went (the long press's `ReactionBar` adds and takes back).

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

/// Someone typing: three dots that bob in turn round their line's middle, still under Reduce Motion (they fade
/// instead).

/// A call in the chat (§10.4): one centred muted capsule, as the day's pill sits, a missed one in `flag` ("Missed video
/// call · 21:04", "Call · 12 min"). The chat's own lines take it too: a system line, the start of his history.

/// A message its sender deleted (D12): a bubble like any on its side, its words kept, muted and italic, and "Deleted"
/// beside its time at its foot. His own Unsend draws the same way, its words saying so and no mark.

/// A day's pill between a chat's messages, sticky at the top while its day scrolls (§10.4): on glass, centred in its
/// own band, so what scrolls under it never shares its row.

/// Where his unread messages start on a chat page, captured when it opened (§10.4): one quiet pill, no band, no rule.

/// What a chat list says where its rows would be (§10.2), one look for every Messaging empty state: no messaging source
/// yet, a filter with no chats, nothing archived. Its mark in a quiet disc, a title (no full stop) and one muted line
/// saying what fills it, centred a fixed step under what is above, so "Archived (N)" follows at the list's spacing.

/// A chat's open link (`ChatOpen`, §9.2) in the one open-in-app look: shown only when an app on the phone takes it
/// (`ChatOpen.isShown`, its scheme in `LSApplicationQueriesSchemes`). A tap opens the exact thread; an `https` link
/// opens only in its app (`.universalLinksOnly`), never Safari, and when it can't, the app's root does. When nothing
/// opens (the app gone since, or the gallery's every-app pretence), a quiet line under it names the app, until the
/// phone comes back to Life (he may have installed it meanwhile).

/// One answer of Messaging's search (§10.2 "Search results"): a chat named like the words (its face, name and network),
/// or a message holding them, under its chat's face and name with who wrote it, when, and the words around the match,
/// the matched ones in `fg` and strong, the rest muted.

extension Glass {
    /// Glass over a chat's messages (its chips, its translation row, its day pill): tinted with the page, so a photo
    /// or sticker under it never shows through as a blob or swallows its words.
    static var overContent: Glass { .regular.tint(Palette.bg.opacity(Metrics.Opacity.notSent)) }
}
