import LifeConnector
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
}

/// A chat page (§10.4), pushed on Messaging over `ChatPageStore`: its head in the bar, its whole history paged from the
/// bottom, each day under its sticky pill, each message as its network draws it, and his long press. Read on open marks
/// it read while its newest shows; scrolled above them, arrivals wait under the "3 new" pill, the page's one overlay.
/// Its own field at the foot (`ChatComposer`) sends into it; his Sends and Life's draft stand last (`ChatPageSends`).
struct ChatPage: View {
    let presentation: ChatPagePresentation
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var didOpen = false
    @State private var position = ScrollPosition(idType: MessageRef.self)
    @State private var isAtBottom = true
    /// The newest message drawn when he scrolled up from it: "3 new" counts what came after.
    @State private var leftAt: MessageRef?
    /// The message his long press lifted.
    @State private var focus: FocusedMessage?
    /// The message just jumped to (a search hit, a quote), tinted a moment so he sees where he landed.
    @State private var flashed: MessageRef?
    /// The page moves under his finger or its fling: the pinned day pill shows only then, as WhatsApp's does.
    @State private var isScrolling = false
    /// The scroll's top inset (under the bar): where a pinned day pill sits.
    @State private var topInset: CGFloat = 0

    private var page: ChatPageStore { life.messaging.page(presentation.target) }
    /// The chats Messaging's path still shows a page of.
    private var shownTargets: Set<ChatPageTarget> {
        Set(door.messagingPath.compactMap { if case .chatPage(let shown) = $0.what { shown.target } else { nil } })
    }
    private var chat: ChatPageChat? { page.read.value?.chat }

    /// His field under the page (§10.5).
    private var composer: some View { ChatComposer(target: presentation.target, isMenuOpen: focus != nil) }

    var body: some View {
        content
            .background(Palette.bg.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.hidden, for: .tabBar)
            .chatPageHead(head, pictures: headPictures)
            .safeAreaBar(edge: .bottom, spacing: 0) { composer }
            .task {
                // Back from Life, or back from another page of this chat: the store is still open.
                guard !didOpen || !page.isOpen else { return }
                didOpen = true
                await page.open(around: presentation.around)
                if let around = presentation.around { await land(on: around) }
            }
            .task(id: pictureIDs) {
                async let people: Void = life.parties.pictures.want(pictureIDs.people)
                async let chats: Void = life.messaging.chatPictures.want(pictureIDs.chats)
                _ = await (people, chats)
            }
            // A tab switch hides the page without closing it; it closes once no page of this chat is left on the path.
            .onDisappear { life.messaging.closePages(notIn: shownTargets) }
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
        return isOwnPicture ? life.messaging.chatPictures : life.parties.pictures
    }

    private var head: ChatPageHead {
        guard let chat else {
            // Not read yet (or out of reach): the head its row showed, so it never loses its face and network.
            guard let row = heldRow else {
                return ChatPageHead(
                    faces: [], name: presentation.name ?? "", subline: "",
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
            open: chat.open,
            openInfo: { door.open(.chatInfo(presentation.target)) })
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        if let chat {
            messages(of: chat)
        } else if life.isOutOfReach {
            heldOnly
        } else if case .failed(let why) = page.read.phase {
            PageLoadNotice.failed(why) { Task { await page.open(around: presentation.around) } }
        } else {
            Spinner().frame(maxWidth: .infinity, maxHeight: .infinity).transition(Motion.replaces)
        }
    }

    /// This chat's row in a list he holds: what the page shows before its first read.
    private var heldRow: ChatRow? {
        (life.messaging.list.rows + life.messaging.archived.rows).first { $0.target == presentation.target }
    }

    /// Out of reach with nothing read: the mark, then what is already known, its row's last message at the foot as its
    /// bubble, and when it opens. Never a blank page.
    private var heldOnly: some View {
        VStack(spacing: Metrics.Spacing.m) {
            notices(of: nil)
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

    /// Life out of reach, then this chat's network when it can't send, at the top of the content column (P6).
    @ViewBuilder private func notices(of chat: ChatPageChat?) -> some View {
        if life.isOutOfReach { MessagingOutOfReach().padding(.vertical, Metrics.Spacing.s) }
        DraftLandingNotice(chat: presentation.target)
        if let chat, let line = chat.networkReach.notice(Channel.name(chat.networks.first)) {
            NoticeBlock(title: line, message: "Delete for me still works here", mark: .alert)
                .padding(.vertical, Metrics.Spacing.s)
                .transition(Motion.appears)
        }
    }

    private func messages(of chat: ChatPageChat) -> some View {
        let days = Self.days(page.shown, places: page.places)
        let dividers = page.unreadDividers
        let newest = page.shown.last?.message.id
        return ScrollView {
            LazyVStack(spacing: 0, pinnedViews: .sectionHeaders) {
                notices(of: chat)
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
                                openFile: openFile, focus: { lift($0) }, isFocused: focus?.id == item.id
                            )
                            .id(item.id)
                            // A quiet wash, no border, the page's width: where he landed.
                            .background {
                                if flashed == item.id {
                                    Palette.ai.opacity(Metrics.Opacity.wash * 1.5)
                                        .padding(.horizontal, -Metrics.Spacing.l).transition(.opacity)
                                }
                            }
                            .onAppear { if item.index <= Self.earlierAt { Task { await page.readEarlier() } } }
                            // Read on open: every bubble reports, so an arrival off screen is never taken as seen.
                            .onScrollVisibilityChange(threshold: 0.5) { isShown in
                                Task { await page.shows(item.id, isShown) }
                            }
                        }
                    } header: {
                        DayPill(
                            day: chatDayOf(day.day, now: life.now(), calendar: .autoupdatingCurrent),
                            pinnedAt: topInset, isScrolling: isScrolling)
                    }
                }
                if page.isReadingLater {
                    Spinner(size: .small).frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.m)
                }
                typing(in: chat)
                ChatPageSends(target: presentation.target, chat: chat)
            }
            .scrollTargetLayout()
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.bottom, Metrics.Spacing.m)
            .motion(Motion.rise, value: newest)
            .motion(Motion.standard, value: page.showsHidden)
        }
        .contentMargins(.top, Metrics.Spacing.l, for: .scrollContent)
        .scrollPosition($position)
        .onScrollPhaseChange { _, phase in isScrolling = phase.isScrolling }
        .onScrollGeometryChange(for: CGFloat.self) {
            $0.contentInsets.top
        } action: { _, top in
            topInset = top
        }
        // Opened at the newest; at the bottom an arrival keeps it there, while above it nothing moves.
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
        .defaultScrollAnchor(isAtBottom ? .bottom : nil, for: .sizeChanges)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.visibleRect.maxY >= geometry.contentSize.height - Metrics.tapTarget
        } action: { _, isAtBottom in
            self.isAtBottom = isAtBottom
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
    static let space = "chatPage"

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
            NewMessagesPill(count: count) { Motion.animate(Motion.standard) { position.scrollTo(edge: .bottom) } }
                .padding(.bottom, Metrics.Spacing.m)
                .transition(Motion.appears)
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
        try? await Task.sleep(for: .seconds(1.5))
        Motion.animate(Motion.standard) { if flashed == message { flashed = nil } }
    }

    private func openFile(_ file: ChatFile) {
        door.open(.file(FilePresentation(name: file.name ?? Self.word(of: file.kind), source: .chat(file.token))))
    }

    static func word(of kind: ChatFile.Kind) -> String {
        switch kind {
        case .photo: "Photo"
        case .video, .gif: "Video"
        case .voice: "Voice message"
        case .sticker: "Sticker"
        case .file, .unknown: "File"
        }
    }

    // MARK: Days

    /// How close to the oldest held message a row asks for the page before it.
    private static let earlierAt = 15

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

    /// The shown messages by day, each with its place among its neighbours and its index from the oldest held.
    private static func days(
        _ shown: [(message: ChatMessage, look: ChatMessage.Look)], places: [ChatRuns.Place]
    ) -> [Day] {
        var days: [Day] = []
        for (i, (message, look)) in shown.enumerated() {
            let item = Item(message: message, look: look, place: places[i], index: i)
            if let day = places[i].newDay
                ?? (days.isEmpty ? Calendar.autoupdatingCurrent.startOfDay(for: message.at) : nil)
            {
                days.append(Day(day: day, items: [item]))
            } else {
                days[days.count - 1].items.append(item)
            }
        }
        return days
    }

    struct Day: Identifiable {
        let day: Date
        var items: [Item]
        var id: Date { day }
    }

    struct Item: Identifiable {
        let message: ChatMessage
        let look: ChatMessage.Look
        let place: ChatRuns.Place
        let index: Int
        var id: MessageRef { message.id }
    }
}

/// A day's pill as a section's header: in its place between days always; pinned at the top, only while the page moves,
/// fading once it rests, so it never sits on the message under it (as WhatsApp's floats).
private struct DayPill: View {
    let day: String
    /// The scroll's top inset: a header held there is pinned.
    let pinnedAt: CGFloat
    let isScrolling: Bool
    @State private var isPinned = false

    var body: some View {
        DateSeparator(day: day)
            .onGeometryChange(for: Bool.self) {
                $0.frame(in: .scrollView).minY <= pinnedAt + 1
            } action: {
                isPinned = $0
            }
            .opacity(isPinned && !isScrolling ? 0 : 1)
            .animation(Motion.standard.delay(isScrolling ? 0 : 0.8), value: isPinned && !isScrolling)
    }
}
