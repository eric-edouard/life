import LifeConnector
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
struct StackedFaces: View {
    let faces: [ChatFace]
    var size: CGFloat = Metrics.Chat.stackedFace
    /// Members past the faces Life sent (a group's `more`), counted in "+N".
    var more = 0

    var body: some View {
        let shown = faces.prefix(Metrics.Chat.facesShown)
        let rest = faces.count - shown.count + more
        let step = size * 0.76
        HStack(spacing: step - size) {
            ForEach(Array(shown.enumerated()), id: \.offset) { i, face in
                Face(name: face.name, pictureID: face.pictureID, size: size)
                    .cutUnder(size: size, at: i < shown.count - 1 || rest > 0 ? CGSize(width: step, height: 0) : nil)
            }
            if rest > 0 {
                Text("+\(rest)").font(.metaStrong).monospacedDigit().foregroundStyle(Palette.muted)
                    .lineLimit(1).minimumScaleFactor(0.6)
                    .frame(width: size, height: size).background(Palette.tint, in: .circle)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.label(names: shown.map(\.name), rest: rest))
    }

    static func label(names: [String], rest: Int) -> String {
        let named = names.formatted(.list(type: .and))
        return rest > 0 ? "\(named) and \(rest) more" : named
    }
}

extension View {
    /// Cuts out, with a thin gap, the disc of the same size that sits `offset` from this one: overlapping faces part
    /// without a stroke (the no-borders rule). Nil cuts nothing.
    fileprivate func cutUnder(size: CGFloat, at offset: CGSize?) -> some View {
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
struct ChatListRow: View {
    /// One face: a person, or a group's own picture; more: a group's members.
    let faces: [ChatFace]
    /// The row's networks, newest first (a merged row's two marks at most).
    var networks: [String] = []
    let name: String
    /// "08:12", "Tue", "3 Dec".
    let time: String
    /// "Ben: see you at 6", "You: thanks!", "Missed call".
    let preview: String
    /// The mark before the preview when it stands for a file ("Voice message" takes the bubble's wave).
    var previewMark: Glyph.Mark?
    var unread = 0
    /// Marked unread in Life with nothing new: the dot alone.
    var isMarkedUnread = false
    /// "Mai is typing", in place of the preview.
    var typing: String?
    /// His unsent words in this chat.
    var draft: String?
    var isPinned = false
    var isMuted = false
    /// Why the last mark he tapped did not hold ("Not archived: your computer isn't answering").
    var failure: String?
    /// A group's members past the faces Life sent (its `more`).
    var more = 0

    private var isUnread: Bool { unread > 0 || isMarkedUnread }
    /// What new looks like here: `unread` ink, grey on a muted chat (it asks nothing of him).
    private var newColour: Color { isMuted ? Palette.faint : Palette.unread }

    var body: some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.m) {
            face
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                        Text(name).font(isUnread ? .rowTitle : .titleLight).foregroundStyle(Palette.fg).lineLimit(1)
                        if isMuted {
                            Glyph(.muted, size: Metrics.Chat.badge * 0.8).foregroundStyle(Palette.faint)
                                .accessibilityHidden(true)
                        }
                    }
                    .layoutPriority(1)
                    Spacer(minLength: 0)
                    if isPinned {
                        Glyph(.pinned, size: Metrics.Chat.badge * 0.8).foregroundStyle(Palette.faint)
                            .accessibilityHidden(true)
                    }
                    Text(time).font(.line).monospacedDigit().lineLimit(1)
                        .foregroundStyle(isUnread ? newColour : Palette.muted)
                }
                HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                    // Two lines' room on every row, whatever fills it.
                    Text(verbatim: " ").font(.body15).lineLimit(2, reservesSpace: true).hidden()
                        .frame(maxWidth: .infinity)
                        .overlay(alignment: .topLeading) { second }
                    marks
                }
                .motion(Motion.standard, value: typing)
            }
        }
        .padding(.vertical, Metrics.Spacing.s + Metrics.Spacing.xs / 2)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityWords)
    }

    private var face: some View {
        let slot = Metrics.Chat.rowFace
        return Group {
            if faces.count > 1 {
                // A group with no picture of its own: two members, one up-left and one down-right, in a person's square.
                let small = slot * 0.6
                // The rest ("+N") on the empty corner opposite the network's mark, on a ring of the page's ground.
                ZStack {
                    Face(name: faces[0].name, pictureID: faces[0].pictureID, size: small)
                        .cutUnder(size: small, at: CGSize(width: slot - small, height: slot - small))
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    Face(name: faces[1].name, pictureID: faces[1].pictureID, size: small)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                    if rest > 0 {
                        Text("+\(rest)").font(.metaStrong).monospacedDigit().foregroundStyle(Palette.muted)
                            .lineLimit(1).minimumScaleFactor(0.6)
                            .padding(.horizontal, Metrics.Spacing.xs)
                            .frame(minWidth: Metrics.Chat.badge + Metrics.Spacing.xs, minHeight: Metrics.Chat.badge)
                            .background(Palette.tint, in: .capsule)
                            .padding(Metrics.Spacing.xs / 2).background(Palette.bg, in: .capsule)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                            .offset(x: Metrics.Spacing.xs, y: -Metrics.Spacing.xs / 2)
                    }
                }
            } else if let face = faces.first {
                Face(name: face.name, pictureID: face.pictureID, size: slot)
            } else {
                // A number no one is known by.
                Glyph(.person, size: slot / 2).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Palette.tint, in: .circle)
            }
        }
        .frame(width: slot, height: slot)
        .overlay(alignment: .bottomTrailing) {
            // Each network's mark, newest first, on a ring of the page's ground: a merged row shows its two.
            if !networks.isEmpty {
                HStack(spacing: 0) {
                    ForEach(networks.prefix(2), id: \.self) { network in
                        NetworkMark(network: network, size: Metrics.Chat.badge)
                            .padding(Metrics.Spacing.xs / 2).background(Palette.bg, in: .circle)
                    }
                }
                .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.xs / 2)
            }
        }
    }

    @ViewBuilder private var second: some View {
        if let failure {
            Text(failure).font(.body15).foregroundStyle(Palette.flag).lineLimit(2).appears(Motion.fade)
        } else if let typing {
            HStack(spacing: Metrics.Spacing.s) {
                TypingDots()
                Text(typing).font(.body15).foregroundStyle(Palette.muted).lineLimit(1)
            }
            .appears(Motion.fade)
        } else if let draft {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                Text("Draft").font(.metaStrong).foregroundStyle(Palette.ai)
                    .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs / 2)
                    .overlay { Capsule().strokeBorder(Palette.ai, style: ChatLook.dashed) }
                Text(draft).font(.body15).foregroundStyle(Palette.ai).lineLimit(2)
            }
            .appears(Motion.fade)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                if let previewMark { Glyph(previewMark, size: Metrics.Chat.badge * 0.85) }
                Text(preview).font(.body15).lineLimit(2)
            }
            .foregroundStyle(Palette.muted)
            .appears(Motion.fade)
        }
    }

    /// The trailing column's foot, under the time: the count, or the dot.
    private var marks: some View {
        Group {
            if unread > 0 {
                Text(unread > 999 ? "999+" : "\(unread)").font(.metaStrong).monospacedDigit()
                    .foregroundStyle(Palette.on)
                    .padding(.horizontal, Metrics.Spacing.xs + Metrics.Spacing.xs / 2)
                    .frame(minWidth: Metrics.countBadge, minHeight: Metrics.countBadge)
                    .background(newColour, in: .capsule)
                    .transition(.scale.combined(with: .opacity))
            } else if isMarkedUnread {
                Circle().fill(newColour).frame(width: Metrics.dot + Metrics.Spacing.xs / 2)
                    .frame(height: Metrics.countBadge)
                    .transition(.scale.combined(with: .opacity))
            }
        }
        .padding(.top, Metrics.Spacing.xs / 2)
        .motion(Motion.rise, value: unread)
        .motion(Motion.rise, value: isMarkedUnread)
    }

    /// The members past the two faces drawn.
    private var rest: Int { faces.count > 1 ? faces.count - 2 + more : 0 }

    private var accessibilityWords: String {
        let second = failure ?? typing ?? draft.map { "Draft: \($0)" } ?? preview
        let marks = [
            rest > 0 ? "\(faces.count + more) people" : nil, isPinned ? "Pinned" : nil, isMuted ? "Muted" : nil,
            unread > 0 ? "\(unread) unread" : isMarkedUnread ? "Unread" : nil,
            networks.isEmpty ? nil : networks.map(Channel.name).formatted(.list(type: .and)),
        ]
        return ([name, time, second] + marks).compactMap(\.self).joined(separator: ", ")
    }
}

/// A chat page's head in the navigation bar (§10.4): its face, or a group's faces, beside the name over a subline (the
/// network and who is in it, or "typing…" in `ai`), on the bar's leading edge and fitted to its height, a tap opening the
/// chat's info. On no glass of its own. A merged chat shows its networks' marks in the subline. A page takes it with
/// `chatPageHead(_:)`, which puts its `ChatOpenLink` on the page under the bar, where a tap reaches it.
struct ChatPageHead: View {
    let faces: [ChatFace]
    let name: String
    /// "Telegram · Lena, Sara and 3 more".
    let subline: String
    /// The chat's networks: one, or a merged chat's.
    var networks: [String] = []
    /// A group's members past `faces` (its `more`), counted in the stack's "+N".
    var more = 0
    var isTyping = false
    /// Where the chat opens in its app; nil: no app on the phone takes it.
    var open: ChatOpen?
    var openInfo: () -> Void = {}

    var body: some View {
        Button(action: openInfo) {
            HStack(spacing: Metrics.Spacing.s) {
                if faces.count > 1 {
                    StackedFaces(faces: faces, size: Metrics.Chat.headFace, more: more)
                } else if let face = faces.first {
                    Face(name: face.name, pictureID: face.pictureID, size: Metrics.Chat.headFace)
                }
                VStack(alignment: .leading, spacing: 0) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg).lineLimit(1)
                    HStack(spacing: Metrics.Spacing.xs) {
                        if networks.count > 1 {
                            ForEach(networks, id: \.self) { NetworkMark(network: $0, size: Metrics.Chat.badge / 4 * 3) }
                        }
                        Text(isTyping ? "typing…" : subline).font(.meta)
                            .foregroundStyle(isTyping ? Palette.ai : Palette.muted).lineLimit(1)
                            .contentTransition(.opacity)
                    }
                    .motion(Motion.standard, value: isTyping)
                }
                // The bar proposes the item next to no width: it takes its words' own, up to a cap.
                .frame(maxWidth: Metrics.Chat.headWords, alignment: .leading)
                .fixedSize(horizontal: true, vertical: false)
            }
        }
        .buttonStyle(.plain)
        // One element, read once: "Ben, WhatsApp" (the face would say the name again).
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name), \(isTyping ? "typing" : subline)")
        .accessibilityAddTraits(.isButton)
        .accessibilityHint("Shows the chat’s details")
    }
}

extension View {
    /// A chat page under its head: the head in the bar's leading slot, its open link the first line under the bar,
    /// 24 pt above the messages. Never in the bar itself: what reaches past the bar's frame takes no taps. `pictures`:
    /// where the head's faces read, when not the page's (a group's own picture).
    func chatPageHead(_ head: ChatPageHead, pictures: PictureCache? = nil) -> some View {
        toolbar {
            ToolbarItem(placement: .topBarLeading) {
                if let pictures { head.environment(pictures) } else { head }
            }
            .sharedBackgroundVisibility(.hidden)
        }
        .safeAreaBar(edge: .top, spacing: 0) {
            if let open = head.open {
                ChatOpenLink(open: open)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, Metrics.Spacing.l)
                    .padding(.top, Metrics.Spacing.s).padding(.bottom, Metrics.Spacing.xl)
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
struct PlatformFilterBar: View {
    /// Each network the list reads, in Life's order (`networkReach`), with its unread count.
    let networks: [(network: String, unread: Int)]
    @Binding var selection: Set<String>
    @AccessibilityFocusState private var focused: String?

    private static let all = "all"

    var body: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                HStack(spacing: Metrics.Spacing.s) {
                    chip(Self.all, isOn: selection.isEmpty) {
                        Text("All").font(.lineStrong)
                    } tap: {
                        selection = []
                    }
                    ForEach(networks, id: \.network) { item in
                        let name = Channel.name(item.network)
                        chip(item.network, isOn: selection.contains(item.network)) {
                            pill(item)
                        } tap: {
                            if selection.contains(item.network) {
                                selection.remove(item.network)
                            } else {
                                selection.insert(item.network)
                            }
                        }
                        .accessibilityLabel(name)
                        .accessibilityValue(item.unread > 0 ? "\(item.unread) unread" : "")
                        .contextMenu {
                            Button("Only \(name)") { selection = [item.network] }
                        } preview: {
                            // The pressed pill alone, never the whole row.
                            HStack(spacing: Metrics.Spacing.xs) { pill(item) }
                                .foregroundStyle(Palette.fg)
                                .padding(.horizontal, Metrics.Spacing.m)
                                .frame(minHeight: Metrics.chip)
                                .background(Palette.tint).background(Palette.bg)
                        }
                        .accessibilityAction(named: "Only \(name)") { selection = [item.network] }
                    }
                }
            }
            .contentMargins(.horizontal, Metrics.Spacing.l, for: .scrollContent)
            .scrollIndicators(.hidden)
            .onChange(of: focused) { _, network in
                guard let network else { return }
                Motion.animate(Motion.standard) { reader.scrollTo(network, anchor: .center) }
            }
            .onChange(of: selection) { scrollToPick(reader) }
            .onChange(of: networks.map(\.network)) { scrollToPick(reader) }
        }
        .motion(Motion.standard, value: selection)
    }

    /// All back at the leading edge when nothing is picked; else the first pill picked, in the row's order, only as far as
    /// it is clipped (no anchor: the least scroll), so a row that fits from All never moves.
    private func scrollToPick(_ reader: ScrollViewProxy) {
        let first = networks.first { selection.contains($0.network) }?.network
        Motion.animate(Motion.standard) {
            if let first { reader.scrollTo(first) } else { reader.scrollTo(Self.all, anchor: .leading) }
        }
    }

    @ViewBuilder private func pill(_ item: (network: String, unread: Int)) -> some View {
        NetworkMark(network: item.network)
        Text(Channel.name(item.network)).font(.lineStrong)
        if item.unread > 0 { Text("\(item.unread)").font(.meta).monospacedDigit() }
    }

    private func chip(
        _ id: String, isOn: Bool, @ViewBuilder _ label: () -> some View, tap: @escaping () -> Void
    ) -> some View {
        Button(action: tap) {
            HStack(spacing: Metrics.Spacing.xs) { label() }
                .foregroundStyle(isOn ? Palette.on : Palette.fg)
                .padding(.horizontal, Metrics.Spacing.m)
                .frame(minHeight: Metrics.chip)
                .background(isOn ? Palette.fg : Palette.tint, in: .capsule)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .id(id)
        .accessibilityFocused($focused, equals: id)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

/// A message's reactions (§10.4), as capsules on its bubble's foot (mirrored on his side): the emoji and how many, on
/// the received bubble's fill, his own on the quiet `tint` with `fg` ink. A bubble takes them with `reactions(_:isOnMine:)`,
/// on its bottom edge as the networks draw them. A tap lists who reacted, read-only; his own on its way shows at half
/// strength until it went (the long press's `ReactionBar` adds and takes back).
struct ReactionPills: View {
    struct Reaction: Identifiable, Equatable {
        let emoji: String
        /// Who reacted with it, as the chat names them.
        let who: [String]
        let isMine: Bool
        /// His, asked and not yet gone (added or taken back).
        var isPending = false
        var id: String { emoji }
    }

    let reactions: [Reaction]
    /// On his bubble: the pills sit on his side.
    var isOnMine = false

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            ForEach(reactions) { reaction in
                Menu {
                    ForEach(reaction.who, id: \.self) { Text($0) }
                } label: {
                    HStack(spacing: Metrics.Spacing.xs / 2) {
                        Text(reaction.emoji).font(.line)
                        if reaction.who.count > 1 {
                            Text("\(reaction.who.count)").font(reaction.isMine ? .metaStrong : .meta).monospacedDigit()
                                .foregroundStyle(reaction.isMine ? Palette.fg : Palette.muted)
                        }
                    }
                    .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs / 2)
                    // Opaque under its fill: the bubble's edge never shows through.
                    .background(reaction.isMine ? Palette.tint : Palette.glass, in: .capsule)
                    .background(Palette.bg, in: .capsule)
                    .opacity(reaction.isPending ? 0.5 : 1)
                    // The pill stays small on the bubble's foot; its tap reaches a 44 pt target round it.
                    .contentShape(.rect.inset(by: -Metrics.Spacing.m))
                }
                .menuStyle(.button).buttonStyle(.plain)
                .accessibilityLabel("\(reaction.emoji), \(StackedFaces.label(names: reaction.who, rest: 0))")
                .appears(.scale.combined(with: .opacity))
            }
        }
        // Inset onto the bubble's corner, never on its rounded edge.
        .padding(.horizontal, Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: isOnMine ? .trailing : .leading)
        .motion(Motion.react, value: reactions)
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
        .padding(.bottom, reactions.isEmpty ? 0 : Metrics.Spacing.xs)
    }
}

/// Someone typing: three dots that bob in turn round their line's middle, still under Reduce Motion (they fade
/// instead).
struct TypingDots: View {
    /// One rise of each dot, in seconds.
    private static let period = 1.2
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: Metrics.Spacing.xs / 2) {
                ForEach(0..<3, id: \.self) { i in
                    let phase = (sin(t * 2 * .pi / Self.period - Double(i) * 0.9) + 1) / 2
                    Circle().fill(Palette.muted)
                        .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                        .opacity(0.35 + 0.65 * phase)
                        .offset(y: reduceMotion ? 0 : (0.5 - phase) * Metrics.Spacing.xs)
                }
            }
        }
        .frame(minHeight: Metrics.Spacing.l, alignment: .center)
        .accessibilityLabel("Typing")
    }
}

/// A call in the chat (§10.4): one centred muted capsule, as the day's pill sits, a missed one in `flag` ("Missed video
/// call · 21:04", "Call · 12 min"). The chat's own lines take it too: a system line, the start of his history.
struct CallLine: View {
    let text: String
    var isMissed = false

    var body: some View {
        Text(text).font(.meta).foregroundStyle(isMissed ? Palette.flag : Palette.muted)
            .multilineTextAlignment(.center)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
            .background(Palette.tint, in: .capsule)
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xs)
    }
}

/// A message its sender deleted (D12): a bubble like any on its side, its words kept, muted and italic, and "Deleted"
/// beside its time at its foot. His own Unsend draws the same way, its words saying so and no mark.
struct DeletedLine: View {
    let text: String
    var isMine = false
    let look: ChatLook
    /// "21:04".
    let time: String
    /// Beside the time; nil: the time alone.
    var mark: String? = "Deleted"

    var body: some View {
        MessageBubble(tone: isMine ? .washed : .theirs, look: look) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) {
                    words; foot
                }
                VStack(alignment: .trailing, spacing: Metrics.Spacing.xs / 2) {
                    words.frame(maxWidth: .infinity, alignment: .leading)
                    foot
                }
            }
        }
        .font(.body15)
        // A step back from a live bubble: gone from the chat, kept by Life. His own sits on the washed fill already, so
        // a second fade would take its words under readable contrast in dark.
        .opacity(isMine ? 1 : Metrics.Opacity.dim * 1.4)
        .messageSide(isMine: isMine)
        .accessibilityElement(children: .combine)
    }

    private var words: some View { Text(text).italic().foregroundStyle(Palette.muted) }

    private var foot: some View {
        Text(mark.map { "\($0) · \(time)" } ?? time).font(.meta).monospacedDigit().foregroundStyle(Palette.muted)
            .fixedSize()
    }
}

/// A day's pill between a chat's messages, sticky at the top while its day scrolls (§10.4): on glass, centred in its
/// own band, so what scrolls under it never shares its row.
struct DateSeparator: View {
    /// "Today", "Tue 3 Dec".
    let day: String

    var body: some View {
        Text(day).font(.metaStrong).foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
            .glassEffect(.regular, in: .capsule)
            .frame(maxWidth: .infinity)
            .padding(.top, Metrics.Spacing.s).padding(.bottom, Metrics.Spacing.xs)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Where his unread messages start on a chat page, captured when it opened (§10.4): one quiet pill, no band, no rule.
struct UnreadDivider: View {
    var body: some View {
        Text("Unread").font(.metaStrong).foregroundStyle(Palette.unread)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
            .background(Palette.tint, in: .capsule)
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.s)
            .accessibilityAddTraits(.isHeader)
    }
}

/// What a chat list says where its rows would be (§10.2), one look for every Messaging empty state: no messaging source
/// yet, a filter with no chats, nothing archived. Its mark in a quiet disc, a title (no full stop) and one muted line
/// saying what fills it, centred a fixed step under what is above, so "Archived (N)" follows at the list's spacing.
struct ChatListEmpty: View {
    let title: String
    let message: String
    var mark: Glyph.Mark = .bubble

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Glyph(mark, size: Metrics.Chat.rowFace / 2).foregroundStyle(Palette.muted)
                .frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace)
                .background(Palette.tint, in: .circle)
                .padding(.bottom, Metrics.Spacing.xs)
            Text(title).font(.header).foregroundStyle(Palette.fg)
            Text(message).font(.body15).foregroundStyle(Palette.muted)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, Metrics.Spacing.xl).padding(.top, Metrics.Spacing.xl).padding(.bottom, Metrics.Spacing.l)
        .accessibilityElement(children: .combine)
    }
}

/// A chat's open link (`ChatOpen`, §9.2) in the one open-in-app look: shown only when an app on the phone takes it
/// (`ChatOpen.isShown`, its scheme in `LSApplicationQueriesSchemes`). A tap opens the exact thread; an `https` link
/// opens only in its app (`.universalLinksOnly`), never Safari, and when it can't, the app's root does. When nothing
/// opens (the app gone since, or the gallery's every-app pretence), a quiet line under it names the app, until the
/// phone comes back to Life (he may have installed it meanwhile).
struct ChatOpenLink: View {
    let open: ChatOpen
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled
    @Environment(\.scenePhase) private var scenePhase
    @State private var isMissing = false

    var body: some View {
        if open.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) }) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                OpenInAppLink(open.label, url: open.url)
                    .buttonStyle(.plain)
                    .environment(
                        \.openURL,
                        OpenURLAction { _ in
                            Task {
                                isMissing = !(await Self.opens(open))
                                if isMissing { AccessibilityNotification.Announcement(missing).post() }
                            }
                            return .handled
                        }
                    )
                if isMissing { Text(missing).font(.meta).foregroundStyle(Palette.muted).appears(Motion.fade) }
            }
            .motion(Motion.standard, value: isMissing)
            .onChange(of: scenePhase) { _, phase in if phase == .active { isMissing = false } }
        }
    }

    private var missing: String { "\(open.appName) isn’t on this phone" }

    /// Opens the link, else its app's root; false when neither opens.
    static func opens(_ open: ChatOpen) async -> Bool {
        let app = UIApplication.shared
        if await app.open(open.url, options: open.isUniversal ? [.universalLinksOnly: true] : [:]) { return true }
        guard let fallback = open.fallback else { return false }
        return await app.open(fallback)
    }
}

/// One answer of Messaging's search (§10.2 "Search results"): a chat named like the words (its face, name and network),
/// or a message holding them, under its chat's face and name with who wrote it, when, and the words around the match,
/// the matched ones in `fg` and strong, the rest muted.
struct ChatSearchRow: View {
    let faces: [ChatFace]
    let network: String
    let name: String
    /// When the message was written ("08:12", "Tue"); nil on a chat.
    var time: String?
    /// "You", a group's writer; nil in a 1:1 or on a chat.
    var sender: String?
    /// The message's words around the match; nil on a chat.
    var snippet: [ChatSnippet.Run]?

    var body: some View {
        HStack(alignment: snippet == nil ? .center : .top, spacing: Metrics.Spacing.m) {
            face
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg).lineLimit(1)
                    Spacer(minLength: 0)
                    if let time { Text(time).font(.meta).foregroundStyle(Palette.muted) }
                }
                if let snippet {
                    words(snippet).font(.line).lineLimit(2)
                } else {
                    Text(Channel.name(network)).font(.line).foregroundStyle(Palette.muted)
                }
            }
        }
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.tapTarget)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var face: some View {
        let size = Metrics.Chat.rowFace
        return Group {
            // A group's first two faces, overlapping inside the one face's square.
            if faces.count > 1 {
                StackedFaces(faces: Array(faces.prefix(2)), size: size / 1.76)
            } else {
                Face(name: faces.first?.name ?? name, pictureID: faces.first?.pictureID, size: size)
            }
        }
        .frame(width: size, height: size)
        // The list rows' face, ring and offset, so a result reads as the row it opens.
        .overlay(alignment: .bottomTrailing) {
            NetworkMark(network: network, size: Metrics.Chat.badge)
                .padding(Metrics.Spacing.xs / 2).background(Palette.bg, in: .circle)
                .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.xs / 2)
        }
    }

    /// "Ben: " muted, then the snippet: its matches in `fg` and strong, the rest muted.
    private func words(_ runs: [ChatSnippet.Run]) -> Text {
        var text = AttributedString(sender.map { "\($0): " } ?? "")
        text.foregroundColor = Palette.muted
        for run in runs {
            var part = AttributedString(run.text)
            part.foregroundColor = run.isMatch ? Palette.fg : Palette.muted
            if run.isMatch { part.inlinePresentationIntent = .stronglyEmphasized }
            text += part
        }
        return Text(text)
    }
}
