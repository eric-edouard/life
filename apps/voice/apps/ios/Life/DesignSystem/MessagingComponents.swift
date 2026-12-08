import LifeConnector
import LifeUI
import SwiftUI
import UIKit

// Messaging's pieces (spec §10.2, §10.4): a chat list's row and filter, a chat page's head and the lines between its
// bubbles. They take plain values; the screens map Kit's chat models onto them. Bubbles are `MessageBubble` (LifeUI),
// coloured by the network's `ChatLook`; nothing here writes a colour of its own.

/// A group's faces, overlapping by under a third, at most `Metrics.Chat.facesShown`, then "+N" for the rest. Each is
/// cut where the next sits, so they part on any page with no ring drawn, and every initial stays whole.
struct StackedFaces: View {
    let parties: [Party]
    var size: CGFloat = Metrics.Chat.stackedFace

    var body: some View {
        let shown = parties.prefix(Metrics.Chat.facesShown)
        let rest = parties.count - shown.count
        let step = size * 0.72
        HStack(spacing: step - size) {
            ForEach(Array(shown.enumerated()), id: \.offset) { i, party in
                Face(party: party, size: size)
                    .cutUnder(size: size, at: i < shown.count - 1 || rest > 0 ? CGSize(width: step, height: 0) : nil)
            }
            if rest > 0 {
                Text("+\(rest)").font(.metaStrong).monospacedDigit().foregroundStyle(Palette.fg)
                    .lineLimit(1).minimumScaleFactor(0.6)
                    .frame(width: size, height: size).background(Palette.glass, in: .circle)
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

/// One chat in the list (§10.2): its face with its network's mark (a merged row shows up to two), the name and time,
/// then the newest message in two muted lines, or who is typing, or his draft; the unread count, pin and mute trailing.
struct ChatListRow: View {
    /// One person's face, or a group's members.
    let faces: [Party]
    /// The row's networks, newest first (a merged row's two marks at most).
    var networks: [String] = []
    let name: String
    /// "08:12", "Tue", "3 Dec".
    let time: String
    /// "Ben: see you at 6", "Voice message, 0:42", "Missed call".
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

    private var isUnread: Bool { unread > 0 || isMarkedUnread }

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            face
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    Text(name).font(isUnread ? .rowTitle : .titleLight).foregroundStyle(Palette.fg).lineLimit(1)
                    Spacer(minLength: 0)
                    Text(time).font(isUnread ? .metaStrong : .meta).monospacedDigit()
                        .foregroundStyle(isUnread ? Palette.unread : Palette.muted)
                }
                HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                    second.frame(maxWidth: .infinity, alignment: .leading)
                    marks
                }
                .motion(Motion.standard, value: typing)
            }
        }
        .padding(.vertical, Metrics.Spacing.s)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var face: some View {
        let slot = Metrics.Chat.rowFace
        return Group {
            if faces.count > 1 {
                // A group: two faces, one up-left and one down-right, in the same square as a person's.
                let small = slot * 0.64
                ZStack {
                    Face(party: faces[0], size: small)
                        .cutUnder(size: small, at: CGSize(width: slot - small, height: slot - small))
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    Face(party: faces[1], size: small)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                }
            } else if let party = faces.first {
                Face(party: party, size: slot)
            } else {
                // A number no one is known by.
                Glyph(.person, size: slot / 2).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Palette.tint, in: .circle)
            }
        }
        .frame(width: slot, height: slot)
        .overlay(alignment: .bottomTrailing) {
            // Each network's mark, newest first: a merged row shows its two.
            if !networks.isEmpty {
                HStack(spacing: Metrics.Spacing.xs / 2) {
                    ForEach(networks.prefix(2), id: \.self) { NetworkMark(network: $0, size: Metrics.Chat.badge) }
                }
                .padding(Metrics.Spacing.xs / 2).background(Palette.bg, in: .capsule)
                .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.xs / 2)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(networks.map(Channel.name).formatted(.list(type: .and)))
            }
        }
    }

    @ViewBuilder private var second: some View {
        if let typing {
            HStack(spacing: Metrics.Spacing.s) {
                TypingDots()
                Text(typing).font(.line).foregroundStyle(Palette.ai).lineLimit(1)
            }
            .appears(Motion.fade)
        } else if let draft {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                Text("Draft").font(.metaStrong).foregroundStyle(Palette.ai)
                    .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs / 2)
                    .overlay { Capsule().strokeBorder(Palette.ai, style: ChatLook.dashed) }
                Text(draft).font(.line).foregroundStyle(Palette.ai).lineLimit(2)
            }
            .appears(Motion.fade)
        } else {
            HStack(alignment: .top, spacing: Metrics.Spacing.xs) {
                if let previewMark { Glyph(previewMark, size: Metrics.Chat.badge) }
                Text(preview).font(.line).lineLimit(2)
            }
            .foregroundStyle(Palette.muted)
            .appears(Motion.fade)
        }
    }

    private var marks: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            // The messaging apps' own marks: a moon would say Focus, a map pin a place.
            if isMuted { Glyph(.muted, size: Metrics.Chat.badge) }
            if isPinned { Glyph(.pinned, size: Metrics.Chat.badge) }
            if unread > 0 {
                Text(unread > 999 ? "999+" : "\(unread)").font(.metaStrong).monospacedDigit()
                    .foregroundStyle(Palette.on)
                    .padding(.horizontal, Metrics.Spacing.xs + Metrics.Spacing.xs / 2)
                    .frame(minWidth: Metrics.countBadge, minHeight: Metrics.countBadge)
                    .background(Palette.unread, in: .capsule)
            } else if isMarkedUnread {
                Circle().fill(Palette.unread).frame(width: Metrics.dot, height: Metrics.dot)
            }
        }
        .font(.meta).foregroundStyle(Palette.faint)
        .motion(Motion.rise, value: unread)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            [
                isMuted ? "Muted" : nil, isPinned ? "Pinned" : nil,
                unread > 0 ? "\(unread) unread" : isMarkedUnread ? "Unread" : nil,
            ].compactMap(\.self).joined(separator: ", "))
    }
}

/// A chat page's head in the navigation bar (§10.4): its face, or a group's faces, beside the name over a subline (the
/// network and who is in it, or "typing…" in `ai`), on the bar's leading edge and fitted to its height, a tap opening the
/// chat's info. On no glass of its own. A merged chat shows its networks' marks in the subline. A page takes it with
/// `chatPageHead(_:)`, which puts its `ChatOpenLink` on the page under the bar, where a tap reaches it.
struct ChatPageHead: View {
    let faces: [Party]
    let name: String
    /// "Telegram · Lena, Sara and 3 more".
    let subline: String
    /// The chat's networks: one, or a merged chat's.
    var networks: [String] = []
    var isTyping = false
    /// Where the chat opens in its app; nil: no app on the phone takes it.
    var open: ChatOpen?
    var openInfo: () -> Void = {}

    var body: some View {
        Button(action: openInfo) {
            HStack(spacing: Metrics.Spacing.s) {
                if faces.count > 1 {
                    StackedFaces(parties: faces, size: Metrics.Chat.headFace)
                } else if let party = faces.first {
                    Face(party: party, size: Metrics.Chat.headFace)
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
            }
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows the chat's details")
    }
}

extension View {
    /// A chat page under its head: the head in the bar's leading slot, its open link the first line under the bar,
    /// 24 pt above the messages. Never in the bar itself: what reaches past the bar's frame takes no taps.
    func chatPageHead(_ head: ChatPageHead) -> some View {
        toolbar {
            ToolbarItem(placement: .topBarLeading) { head }.sharedBackgroundVisibility(.hidden)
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
/// screen's edges; the chosen ones inverted (`on` on `fg`). A tap keeps one network on or off; a long press, or the
/// accessibility action, offers "Only this one". An empty selection is All. A pill picked or reached by VoiceOver
/// scrolls to the row's middle, so a half-shown one is whole before it is pressed.
struct PlatformFilterBar: View {
    /// Each network the list reads, in Life's order (`networkReach`), with its unread count.
    let networks: [(network: String, unread: Int)]
    @Binding var selection: Set<String>
    @AccessibilityFocusState private var focused: String?
    /// The pill last picked or focused, scrolled into view.
    @State private var shown: String?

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
                        chip(item.network, isOn: selection.contains(item.network)) {
                            NetworkMark(network: item.network)
                            Text(Channel.name(item.network)).font(.lineStrong)
                            if item.unread > 0 { Text("\(item.unread)").font(.meta).monospacedDigit() }
                        } tap: {
                            if selection.contains(item.network) {
                                selection.remove(item.network)
                            } else {
                                selection.insert(item.network)
                            }
                        }
                        .accessibilityLabel(Channel.name(item.network))
                        .accessibilityValue(item.unread > 0 ? "\(item.unread) unread" : "")
                        .contextMenu {
                            Button("Only this one") { selection = [item.network] }
                        }
                        .accessibilityAction(named: "Only this one") { selection = [item.network] }
                    }
                }
            }
            .contentMargins(.horizontal, Metrics.Spacing.l, for: .scrollContent)
            .scrollIndicators(.hidden)
            .onChange(of: focused) { _, network in if let network { shown = network } }
            .onChange(of: shown) { _, network in
                guard let network else { return }
                Motion.animate(Motion.standard) { reader.scrollTo(network, anchor: .center) }
            }
        }
        .motion(Motion.standard, value: selection)
    }

    private func chip(
        _ id: String, isOn: Bool, @ViewBuilder _ label: () -> some View, tap: @escaping () -> Void
    ) -> some View {
        Button {
            tap()
            shown = id
        } label: {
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
/// on its bottom edge as the networks draw them. A tap lists who reacted, read-only; adding and removing are D's.
struct ReactionPills: View {
    struct Reaction: Identifiable, Equatable {
        let emoji: String
        /// Who reacted with it, as the chat names them.
        let who: [String]
        let isMine: Bool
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
                    // The pill stays small on the bubble's foot; its tap reaches a full target round it.
                    .contentShape(.rect.inset(by: -Metrics.Spacing.s))
                }
                .menuStyle(.button).buttonStyle(.plain)
                .accessibilityLabel("\(reaction.emoji), \(StackedFaces.label(names: reaction.who, rest: 0))")
                .appears(.scale.combined(with: .opacity))
            }
        }
        .padding(.horizontal, Metrics.Spacing.s)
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

/// A call in the chat (§10.4): one centred line, muted, a missed one in `flag` ("Missed video call · 21:04",
/// "Call · 12 min").
struct CallLine: View {
    let text: String
    var isMissed = false

    var body: some View {
        Text(text).font(.line).foregroundStyle(isMissed ? Palette.flag : Palette.muted)
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xs)
    }
}

/// A message its sender deleted (D12): its words kept, muted and italic, under "Deleted".
struct DeletedLine: View {
    let text: String
    var isMine = false

    var body: some View {
        VStack(alignment: isMine ? .trailing : .leading, spacing: Metrics.Spacing.xs / 2) {
            Text("Deleted").font(.metaStrong).foregroundStyle(Palette.muted)
            Text(text).font(.heading).fontWeight(.regular).italic().foregroundStyle(Palette.muted)
                .multilineTextAlignment(isMine ? .trailing : .leading)
        }
        .messageSide(isMine: isMine)
        .accessibilityElement(children: .combine)
    }
}

/// A day's pill between a chat's messages, a quiet fill, sticky at the top while its day scrolls (§10.4).
struct DateSeparator: View {
    /// "Today", "Tue 3 Dec".
    let day: String

    var body: some View {
        Text(day).font(.metaStrong).foregroundStyle(Palette.muted)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
            .background(Palette.tint, in: .capsule)
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xs)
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

    private var missing: String { "\(open.appName) isn't on this phone" }

    /// Opens the link, else its app's root; false when neither opens.
    private static func opens(_ open: ChatOpen) async -> Bool {
        let app = UIApplication.shared
        if await app.open(open.url, options: open.isUniversal ? [.universalLinksOnly: true] : [:]) { return true }
        guard let fallback = open.fallback else { return false }
        return await app.open(fallback)
    }
}
