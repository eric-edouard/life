import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import NaturalLanguage
import SwiftUI
import Translation
import UIKit

/// What a chat page opens on: a chat or a person's chats merged, the name its row showed (the head's until the page is
/// read), and the message to open around (a search hit, a link); nil: the newest.
struct ChatPagePresentation: Hashable {
    let target: ChatPageTarget
    var name: String?
    var around: MessageRef?
    /// Since when he waits for it, when another page already loaded for it (`DraftLandingPage`).
    var waitingSince: Date?
}

/// A chat page (§10.4), pushed on Messaging over `ChatPageStore`: its head in the bar, its whole history paged from the
/// bottom, each day under its sticky pill, each message as its network draws it, and his long press. Read on open marks
/// it read while its newest shows; scrolled above them, arrivals wait under the "3 new" pill, the page's one overlay.
/// Its own field at the foot (`ChatComposer`) sends into it; his Sends and Life's draft stand last (`ChatPageSends`).
struct ChatPage: View {
    let presentation: ChatPagePresentation
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @Environment(PartyBook.self) private var parties
    @Environment(OutsideThreadDoor.self) private var door
    @State private var didOpen = false
    @State private var position = ScrollPosition(idType: MessageRef.self)
    @State private var isAtBottom = true
    /// The typing bubble's room at the foot: settled only when the page rests, so it never comes or goes under his
    /// finger, and never while he reads above.
    @State private var showsTyping = true
    /// The newest message drawn when he scrolled up from it: "3 new" counts what came after.
    @State private var leftAt: MessageRef?
    /// The message his long press lifted.
    @State private var focus: FocusedMessage?
    /// The message just jumped to (a search hit, a quote), tinted a moment so he sees where he landed.
    @State private var flashed: MessageRef?
    /// The page moves under his finger or its fling: the pinned day pill shows only then, as WhatsApp's does.
    @State private var isScrolling = false
    /// The visible top, under the bar, in the content's space: where a pinned day pill sits.
    @State private var visibleTop = VisibleTop()

    private var page: ChatPageStore { messaging.page(presentation.target) }
    /// The chats Messaging's path still shows a page of.
    private var shownTargets: Set<ChatPageTarget> {
        Set(door.messagingPath.compactMap { if case .chatPage(let shown) = $0.what { shown.target } else { nil } })
    }
    private var chat: ChatPageChat? { page.read.value?.chat }

    /// His field under the page (§10.5), with transparent top room so iOS 26's `.soft` edge blur extends higher.
    private var composer: some View {
        ChatComposer(target: presentation.target, isMenuOpen: focus != nil)
            .padding(.top, Metrics.Spacing.l)
    }

    var body: some View {
        // Stacked, so only what is inside comes and goes: the page's own background and composer never fade with it.
        ZStack { content }
            .background(Palette.bg.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.hidden, for: .tabBar)
            .chatPageHead(head, pictures: headPictures)
            .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { composer }
            .task {
                // Back from Life, or back from another page of this chat: the store is still open.
                guard !didOpen || !page.isOpen else { return }
                didOpen = true
                await page.open(around: presentation.around)
                if let around = presentation.around { await land(on: around) }
            }
            .task(id: pictureIDs) {
                async let people: Void = parties.pictures.want(pictureIDs.people)
                async let chats: Void = messaging.chatPictures.want(pictureIDs.chats)
                _ = await (people, chats)
            }
            // A tab switch hides the page without closing it; it closes once no page of this chat is left on the path.
            .onDisappear { messaging.closePages(notIn: shownTargets) }
            .timesFirstRender("chatPage", ready: chat != nil, rows: page.shown.count)
            .accessibilityIdentifier(AID.chatPage)
    }

    // MARK: Head

    /// A group's own picture is the chat's, held in memory only; any other head face is a person's. The head only:
    /// senders in the page stay people's.
    private var headPictures: PictureCache {
        let (isGroup, picture) =
            chat.map { ($0.isGroup, $0.picture) } ?? heldRow.map { ($0.isGroup, $0.picture) }
            ?? (false, nil)
        let isOwnPicture = isGroup && { if case .one = picture { true } else { false } }()
        return isOwnPicture ? messaging.chatPictures : parties.pictures
    }

    private var head: ChatPageHead {
        guard let chat else {
            // Not read yet (or out of reach): the head its row showed, so it never loses its face and network.
            guard let row = heldRow else {
                let name = presentation.name ?? ""
                return ChatPageHead(
                    faces: ChatFace.of(nil, name: name).faces, name: name, subline: "",
                    openInfo: { door.open(.chatInfo(presentation.target)) })
            }
            let (faces, more) = ChatFace.of(row.picture, name: row.name)
            return ChatPageHead(
                faces: faces, name: row.name,
                subline: chatSublineOf(networks: row.networks, isGroup: row.isGroup, members: row.members),
                networks: row.networks.count > 1 ? row.networks : [], more: more,
                openInfo: { door.open(.chatInfo(presentation.target)) })
        }
        let (faces, more) = ChatFace.of(chat.picture, name: chat.name)
        return ChatPageHead(
            faces: faces, name: chat.name, subline: chat.subline,
            networks: chat.networks.count > 1 ? chat.networks : [], more: more, isTyping: !page.typing.isEmpty,
            typingNames: chat.isGroup ? page.typing : [],
            open: chat.open,
            openInfo: { door.open(.chatInfo(presentation.target)) })
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        if let chat {
            VStack(spacing: Metrics.Spacing.zero) {
                notices
                messages(of: chat)
            }
            .transition(Motion.replaces)
            .task(id: chat.networks) {
                if chat.networks.count > 1 { await messaging.readListFirst(on: .messaging) }
            }
        } else if life.isOutOfReach {
            heldOnly.transition(Motion.replaces)
        } else if case .failed(let why) = page.read.phase {
            PageLoadNotice.failed(why) { Task { await page.open(around: presentation.around) } }
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(maxHeight: .infinity, alignment: .top)
                .transition(Motion.replaces)
        } else {
            PageLoading(since: presentation.waitingSince)
        }
    }

    /// This chat's row in a list he holds: what the page shows before its first read.
    private var heldRow: ChatRow? {
        (messaging.list.rows + messaging.archived.rows).first { $0.target == presentation.target }
    }

    /// Out of reach with nothing read: the mark, then what is already known, its row's last message at the foot as its
    /// bubble, and when it opens. Never a blank page.
    private var heldOnly: some View {
        VStack(spacing: Metrics.Spacing.m) {
            Spacer(minLength: 0)
            if let row = heldRow {
                // The message's own words, never the list's "You: …" line.
                TextBubble(
                    text: row.last.preview, look: .of(row.source), isMine: row.last.fromMe,
                    time: chatTimeOf(row.last.at, calendar: .autoupdatingCurrent))
            }
            Text("This chat opens when your computer answers").font(.line).foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity)
        }
        .padding(.horizontal, Metrics.Spacing.l).padding(.bottom, Metrics.Spacing.l)
    }

    /// Keep recovery in sight even when the history opens on the newest message.
    private var notices: some View {
        ForEach(page.networkNotices, id: \.source) { notice in
            ChatNetworkNotice(title: notice.title, source: notice.source, reach: notice.reach)
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.vertical, Metrics.Spacing.xs)
                .transition(Motion.appears)
        }
    }

    private func messages(of chat: ChatPageChat) -> some View {
        let days = page.days
        let dividers = page.unreadDividers
        let newest = page.shown.last?.message.id
        return ScrollView {
            LazyVStack(spacing: Metrics.Spacing.zero, pinnedViews: .sectionHeaders) {
                // The top of what is held, reached (a fling outran the rows' own asks): the page before it, at once,
                // and again while it stays in sight (a page that added no row leaves it there).
                if page.hasEarlier {
                    Color.clear.frame(height: Metrics.Spacing.hairlineGap)
                        // Its own task: scrolling the sentinel away never cancels a read under way.
                        .task(id: page.earlierCursor) { Task { await page.readEarlier() } }
                }
                if page.isReadingEarlier {
                    Spinner(size: .small).frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.m)
                }
                if page.holdsStart, let first = days.first?.items.first {
                    CallLine(text: chat.startLine(since: first.message.at, calendar: .autoupdatingCurrent))
                        .padding(.vertical, Metrics.Spacing.l)
                }
                ForEach(days) { day in
                    Section {
                        ForEach(day.items) { item in
                            if dividers.contains(item.id) { UnreadDivider() }
                            MessageRow(
                                page: page, item: item, chat: chat, isGroup: chat.isGroup, jump: jump(to:in:),
                                focus: { lift($0) }, isFocused: focus?.id == item.id,
                                isHighlighted: flashed == item.id
                            )
                            .id(item.id)
                            .onAppear { if item.index <= Self.earlierAt { Task { await page.readEarlier() } } }
                            // Read on open: every bubble reports, so an arrival off screen is never taken as seen.
                            .onScrollVisibilityChange(threshold: 0.5) { isShown in
                                Task { await page.shows(item.id, isShown) }
                            }
                        }
                    } header: {
                        DayPill(
                            day: chatDayOf(day.day, now: life.now(), calendar: .autoupdatingCurrent),
                            visibleTop: visibleTop, isScrolling: isScrolling)
                    }
                }
                if page.isReadingLater {
                    Spinner(size: .small).frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.m)
                }
                // At the foot only while he is there: above, the dots coming and going would move what he reads (the
                // head says who is typing).
                if showsTyping { typing(in: chat) }
                ChatPageSends(target: presentation.target, chat: chat)
            }
            .scrollTargetLayout()
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.bottom, Metrics.Spacing.m)
            .motion(Motion.standard, value: page.showsHidden)
            .coordinateSpace(.named(DayPill.content))
        }
        .contentMargins(.top, Metrics.Spacing.l, for: .scrollContent)
        .scrollDismissesKeyboard(.interactively)
        .scrollPosition($position)
        .onChange(of: messaging.sends(presentation.target).outgoing.map(\.id)) { old, new in
            guard let last = new.last, !old.contains(last) else { return }
            leftAt = nil
            isAtBottom = true
            position.scrollTo(edge: .bottom)
        }
        .onScrollPhaseChange { _, phase in
            isScrolling = phase.isScrolling
            if phase == .interacting { page.scrolled() }
            if phase == .idle { showsTyping = isAtBottom }
        }
        // In the content's space: a short chat's bottom anchoring pads the top inset, which alone would hide its day pill.
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top
        } action: { _, top in
            visibleTop.minY = top
        }
        // Opened at the newest. Growth keeps the edge it didn't happen at still: an earlier page or a row measured above
        // never moves what he reads, at the bottom an arrival keeps it there, and a later page (opened around an older
        // message) lands under him.
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
        .defaultScrollAnchor(page.keepsBottomOnGrowth ? .bottom : .top, for: .sizeChanges)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.visibleRect.maxY >= geometry.contentSize.height - Metrics.tapTarget
        } action: { _, isAtBottom in
            self.isAtBottom = isAtBottom
            page.isAtNewest = isAtBottom
            leftAt = isAtBottom ? nil : leftAt ?? newest
            if isAtBottom { Task { await page.readLater() } }
        }
        .scrollDisabled(focus != nil)
        .overlay(alignment: .bottom) { newPill }
        .overlay { lifted }
        .coordinateSpace(.named(Self.space))
    }

    /// The message his long press lifted, with its reaction bar and menu.
    @ViewBuilder private var lifted: some View {
        if let focus {
            MessageFocus(focus) {
                lift(nil)
            } bar: {
                focus.bar
            }.transition(.opacity)
        }
    }

    /// The page's own space: where a message is measured and lifted.
    nonisolated static let space = "chatPage"

    /// Lifts a message on his long press, or puts it back.
    private func lift(_ message: FocusedMessage?) {
        Motion.animate(Motion.rise) { focus = message }
    }

    /// Who is typing, as a bubble of dots at the foot: with the typer's face in a group.
    @ViewBuilder private func typing(in chat: ChatPageChat) -> some View {
        if let typer = page.typing.first {
            HStack(alignment: .bottom, spacing: Metrics.Spacing.s) {
                if chat.isGroup { Face(name: typer, size: Metrics.Chat.headFace) }
                MessageBubble(tone: .theirs, look: .of(chat.networks.first)) { TypingDots() }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, Metrics.Spacing.s)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(page.typing.formatted(.list(type: .and))) typing")
            .transition(Motion.appears)
        }
    }

    @ViewBuilder private var newPill: some View {
        let count = leftAt.map(page.shownCount(after:)) ?? 0
        if !isAtBottom, count > 0, focus == nil {
            NewMessagesPill(count: count) {
                leftAt = nil
                Motion.animate(Motion.standard) { position.scrollTo(edge: .bottom) }
            }
            .padding(.bottom, Metrics.Spacing.m)
            .transition(.asymmetric(insertion: Motion.appears, removal: .identity))
        }
    }

    // MARK: Acts

    /// A reply's quote: to its message, held or read around it; on a merged page, in its own chat's page.
    private func jump(to message: MessageRef, in chat: ChatRef) {
        if page.messages.contains(where: { $0.id == message }) {
            Task { await land(on: message) }
        } else if let there = page.target.pageAround(in: chat) {
            door.open(.chatPage(ChatPagePresentation(target: there, around: message)))
        } else {
            Task {
                await page.open(around: message)
                await land(on: message)
            }
        }
    }

    /// To `message`, centred, once its page has drawn (a scroll asked before the list exists lands nowhere), then a
    /// wash on it once the scroll has settled, held 1.5 s and faded (a cross-fade, so the same under Reduce Motion).
    private func land(on message: MessageRef) async {
        try? await Task.sleep(for: .milliseconds(80))
        Motion.animate(Motion.standard) { position.scrollTo(id: message, anchor: .center) }
        try? await Task.sleep(for: .milliseconds(300))
        Motion.animate(Motion.standard) { flashed = message }
        do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
        Motion.animate(Motion.standard) { if flashed == message { flashed = nil } }
    }

    static func word(of kind: ChatFile.Kind) -> String {
        switch kind {
        case .photo: GlanceCopy.photo
        case .video, .gif: GlanceCopy.video
        case .voice: "Voice message"
        case .sticker: "Sticker"
        case .file, .unknown: GlanceCopy.file
        }
    }

    // MARK: Days

    /// How close to the oldest held message a row asks for the page before it: most of a page ahead, so a fling up
    /// meets messages, not the top edge.
    private static let earlierAt = 40

    /// The pictures the page shows: the chat's own or its people's, and each group sender's.
    private var pictureIDs: PictureIDs {
        guard let chat else { return PictureIDs(people: [], chats: []) }
        let senders = page.messages.compactMap { message -> String? in
            if case .one(let id)? = message.sender?.picture { return id }
            return nil
        }
        let own: [String] = if case .one(let id)? = chat.picture { [id] } else { [] }
        let stacked: [String] = if case .stack(let ids, _)? = chat.picture { ids } else { [] }
        return chat.isGroup
            ? PictureIDs(people: Array(Set(senders + stacked)).sorted(), chats: own)
            : PictureIDs(people: own + stacked, chats: [])
    }

    private struct PictureIDs: Equatable {
        let people: [String]
        let chats: [String]
    }

    typealias Item = ChatDisplayItem

}

/// A day's pill as a section's header: in its place between days always; pinned at the top, only while the page moves,
/// fading once it rests, so it never sits on the message under it (as WhatsApp's floats).
private struct DayPill: View {
    let day: String
    /// The visible top: a header held there is pinned.
    let visibleTop: VisibleTop
    let isScrolling: Bool
    /// Its top in the content's space (`content`, the chat's content).
    @State private var top: CGFloat = .infinity
    static let content = "chatContent"

    private var isPinned: Bool { top <= visibleTop.minY + 1 }

    var body: some View {
        DateSeparator(day: day)
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.frame(in: .named(Self.content)).minY
            } action: { minY in
                top = minY
            }
            .opacity(isPinned && !isScrolling ? 0 : 1)
            .animation(Motion.standard.delay(isScrolling ? 0 : 0.8), value: isPinned && !isScrolling)
    }
}

/// The chat's visible top in its content's space, new every scroll frame: only day pills read it, not the page.
@Observable private final class VisibleTop { var minY: CGFloat = 0 }
