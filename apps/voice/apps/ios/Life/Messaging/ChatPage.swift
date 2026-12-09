import LifeConnector
import LifeUI
import SwiftUI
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
/// It sends nothing: Open in <app> shows off until the chat's open link comes (B); what needs Messaging's sends is D's.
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

    var body: some View {
        content
            .background(Palette.bg.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.hidden, for: .tabBar)
            .chatPageHead(head, pictures: headPictures)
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
        .overlay { if let focus { MessageFocus(focus) { lift(nil) }.transition(.opacity) } }
        .coordinateSpace(.named(Self.space))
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

/// One message on a chat page: a group sender's face and name on a run's first, then its kind's view, its reactions on
/// its foot, and his long press.
private struct MessageRow: View {
    let page: ChatPageStore
    let item: ChatPage.Item
    let chat: ChatPageChat
    let isGroup: Bool
    let jump: (MessageRef, ChatRef) -> Void
    let openFile: (ChatFile) -> Void
    /// Lifts this message into the page's `MessageFocus`.
    let focus: (FocusedMessage) -> Void
    /// Lifted now: drawn by the focus, so not here.
    var isFocused = false
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.pageID) private var pageID
    /// Where it is drawn in the page, for the focus to lift it in place.
    @State private var frame = CGRect.zero
    /// Each photo, video and preview image's thumb, by token; a token that failed holds empty bytes.
    @State private var thumbs: [String: Data] = [:]
    /// A voice note's or a GIF's file on the phone, by token.
    @State private var files: [String: URL] = [:]

    private var message: ChatMessage { item.message }
    /// "21:04".
    private var time: String { chatTimeOf(message.at, calendar: .autoupdatingCurrent) }
    private var look: ChatLook { .of(message.chat.source) }
    private var isMine: Bool { message.fromMe }
    /// A group's others: the face's gutter on every bubble, the face on a run's first.
    private var hasGutter: Bool { isGroup && !isMine && !isLine }
    private var isLine: Bool { message.kind == .call || message.kind == .system }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
            if let tone = item.place.senderTone, let sender = message.sender, !isLine {
                SenderName(name: sender.name, tone: tone)
                    .padding(.leading, hasGutter ? Metrics.Chat.headFace + Metrics.Spacing.s : 0)
            }
            HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                if hasGutter {
                    Group {
                        if item.place.opensRun, let sender = message.sender {
                            Face(name: sender.name, pictureID: sender.picture?.oneID, size: Metrics.Chat.headFace)
                        } else {
                            Color.clear
                        }
                    }
                    .frame(width: Metrics.Chat.headFace, height: Metrics.Chat.headFace)
                }
                shown
            }
        }
        .padding(.top, item.place.opensRun ? Metrics.Spacing.s : Metrics.Spacing.xs / 2)
        .task(id: message.id) { await readThumbs() }
    }

    // MARK: Kinds

    /// The message as drawn, its long press lifting it into the page's `MessageFocus`; hidden in place while lifted.
    private var shown: some View {
        drawn
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .named(ChatPage.space))
            } action: {
                frame = $0
            }
            .opacity(isFocused ? 0 : 1)
            .contentShape(.rect)
            // Over every tap inside it (a reply's quote, a voice note's play, a file, "Edited"): a long press anywhere
            // on the message lifts it; a short tap still reaches what it lands on.
            .highPriorityGesture(LongPressGesture(minimumDuration: 0.35).onEnded { _ in focus(focused) })
            .accessibilityAction(named: "Actions") { focus(focused) }
    }

    @ViewBuilder private var drawn: some View {
        switch item.look.body {
        case .deletedByOthers:
            DeletedLine(
                text: message.text.isEmpty ? ChatPage.word(of: message.files.first?.kind ?? .file) : message.text,
                isMine: isMine, look: look, time: chatTimeOf(message.at, calendar: .autoupdatingCurrent))
        case .hidden:
            kind.hiddenInLife(isMine: isMine)
        case .bubble:
            kind
        }
    }

    @ViewBuilder private var kind: some View {
        if let call = message.call {
            CallLine(text: call.line(at: message.at, calendar: .autoupdatingCurrent), isMissed: call.missed)
        } else if message.kind == .system {
            CallLine(text: message.text)
        } else {
            VStack(alignment: isMine ? .trailing : .leading, spacing: Metrics.Spacing.xs) {
                if let sticker = message.sticker {
                    StickerView(format: sticker.format, alt: sticker.alt ?? "🙂", token: sticker.token, time: time) {
                        form in try await life.messaging.readChatFile(token: sticker.token, form: form)
                    }
                    .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
                } else if let captioned {
                    // Its words caption it: one bubble, as the network draws it.
                    TextBubble(
                        text: message.text, look: look, isMine: isMine, isLastOfRun: item.place.closesRun,
                        quote: quote, time: chatTimeOf(message.at, calendar: .autoupdatingCurrent),
                        delivery: page.delivery(of: message), isEdited: item.look.isEdited,
                        openVersions: { door.open(.messageVersions(message.id)) }
                    ) {
                        file(captioned, isCaptioned: true)
                    }
                } else {
                    ForEach(message.files, id: \.token) { file($0) }
                }
                if !message.text.isEmpty, captioned == nil {
                    TextBubble(
                        text: message.text, look: look, isMine: isMine, isLastOfRun: item.place.closesRun,
                        quote: quote, time: chatTimeOf(message.at, calendar: .autoupdatingCurrent),
                        delivery: page.delivery(of: message), isEdited: item.look.isEdited
                    ) {
                        door.open(.messageVersions(message.id))
                    }
                }
                if let link = message.link, let url = link.url.flatMap(URL.init(string:)) {
                    LinkCard(
                        url: url, line: link.description, title: link.title, image: link.image.flatMap { thumbs[$0] }
                    )
                    .messageSide(isMine: isMine)
                }
            }
            .reactions(
                message.reactions.map { .init(emoji: $0.key, who: $0.names, isMine: $0.mine) }, isOnMine: isMine)
        }
    }

    /// The one photo or video its words caption, drawn inside their bubble; nil where the network sends the words apart
    /// (Messages.app) or it carries more than one file.
    private var captioned: ChatFile? {
        guard !message.text.isEmpty, !look.isCaptionApart, message.files.count == 1, let only = message.files.first,
            only.kind == .photo || only.kind == .video
        else { return nil }
        return only
    }

    /// One file: a GIF's loop, else its bubble; a photo, video or document opens full page on a tap.
    @ViewBuilder private func file(_ file: ChatFile, isCaptioned: Bool = false) -> some View {
        if file.kind == .gif, file.present {
            Group {
                if let url = files[file.token] {
                    LoopingVideo(
                        url: url, open: nil, aspect: Self.aspect(of: file), side: Metrics.Chat.thumb,
                        radius: look.radius)
                } else {
                    Spinner().frame(width: Metrics.Chat.thumb * 0.75, height: Metrics.Chat.thumb * 0.75)
                        .background(Palette.tint, in: .rect(cornerRadius: look.radius))
                }
            }
            .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
            .accessibilityLabel("GIF")
            .task(id: file.token) { await keep(file, form: .playable, named: "loop.mp4") }
        } else if file.kind == .voice {
            FileBubble(
                kind: .audio, name: file.name ?? "Voice message", look: look, isMine: isMine, isPresent: file.present,
                voice: (nil, files[file.token], 0), time: time
            )
            .task(id: file.token) { await keep(file, form: .playable, named: "voice.m4a") }
        } else {
            let thumb = thumbs[file.token]
            Button {
                openFile(file)
            } label: {
                FileBubble(
                    kind: Self.kind(of: file), name: file.name ?? ChatPage.word(of: file.kind), size: file.size,
                    look: look, isMine: isMine, thumb: thumb?.isEmpty == false ? thumb : nil,
                    hasFailed: thumb?.isEmpty == true, isPresent: file.present, isCaptioned: isCaptioned,
                    time: isCaptioned ? nil : time)
            }
            .buttonStyle(.plain)
            .disabled(!file.present)
            .accessibilityHint("Opens the file")
        }
    }

    private var quote: MessageQuote? {
        guard let reply = message.replyTo else { return nil }
        let preview =
            reply.gone ? "Deleted" : reply.preview ?? reply.kind.map { ChatPage.word(of: Self.fileKind(of: $0)) } ?? ""
        return MessageQuote(sender: reply.senderName, preview: preview) { jump(reply.id, message.chat) }
    }

    // MARK: Reads

    /// Every photo's and video's thumb and the link's image, in memory, once per message.
    private func readThumbs() async {
        let tokens =
            message.files.filter { $0.present && ($0.kind == .photo || $0.kind == .video) }.map(\.token)
            + [message.link?.image].compactMap(\.self)
        for token in tokens where thumbs[token] == nil {
            thumbs[token] = (try? await life.messaging.readChatFile(token: token, form: .thumb)) ?? Data()
        }
    }

    /// A file that needs a URL (a voice note, a GIF's loop), into its page's own temp files.
    private func keep(_ file: ChatFile, form: ChatFileForm, named name: String) async {
        guard file.present, files[file.token] == nil, let pageID else { return }
        files[file.token] = try? await PageTempFiles.shared.file("\(file.token)-\(form)", named: name, page: pageID) {
            try await life.messaging.readChatFile(token: file.token, form: form)
        }
    }

    // MARK: Long press

    /// The message lifted (owner's ruling, 9 Dec): Copy, Copy image, Delete for me ("Only in Life") or, on a hidden one
    /// shown, Unhide, off out of reach; then Open in <app>, off until the chat's open link comes (PR B), with when it
    /// comes. The reaction bar's slot, Reply, Forward, Edit and Unsend are D's (§10.4).
    private var focused: FocusedMessage {
        let photos = message.files.filter { $0.kind == .photo && $0.present }.map(\.token)
        var acts: [MessageFocusAct] = []
        if !message.text.isEmpty {
            acts.append(.init(title: "Copy", mark: .copy) { UIPasteboard.general.string = message.text })
        }
        if !photos.isEmpty {
            acts.append(.init(title: photos.count > 1 ? "Copy images" : "Copy image", mark: .photo) { copy(photos) })
        }
        let isHidden = item.look.body == .hidden
        acts.append(
            isHidden
                ? .init(title: "Unhide", isEnabled: !life.isOutOfReach) { hide(false) }
                : .init(
                    title: "Delete for me", subtitle: "Only in Life", mark: .trash, isDestructive: true,
                    isEnabled: !life.isOutOfReach
                ) { hide(true) })
        // PR B: the page's `open` (`ChatOpen`) turns this into `ChatOpenLink`'s open, gated on the app being there.
        let later = [
            MessageFocusAct(title: "Open in \(Channel.name(message.chat.source))", mark: .open, isEnabled: false)
        ]
        let day = chatDayOf(message.at, now: life.now(), calendar: .autoupdatingCurrent)
        return FocusedMessage(
            id: message.id, frame: frame, isMine: isMine,
            time: "\(day) \(chatTimeOf(message.at, calendar: .autoupdatingCurrent))", acts: acts, later: later,
            laterReason: "Comes with the next update", bubble: AnyView(drawn))
    }

    /// The photos themselves (`form=full`), not their 512 px thumbs.
    private func copy(_ photos: [String]) {
        Task {
            var images: [UIImage] = []
            for token in photos {
                if let data = try? await life.messaging.readChatFile(token: token, form: .full),
                    let image = UIImage(data: data)
                {
                    images.append(image)
                }
            }
            if !images.isEmpty { UIPasteboard.general.images = images }
        }
    }

    private func hide(_ isHidden: Bool) { Task { await page.hide(message, isHidden: isHidden) } }

    // MARK: Mapping

    private static func kind(of file: ChatFile) -> FileKind {
        switch file.kind {
        case .photo: .photo
        case .video, .gif: .video
        case .voice: .audio
        case .sticker, .file, .unknown: file.mime == "application/pdf" ? .pdf : .document
        }
    }

    private static func fileKind(of kind: ChatMessage.Kind) -> ChatFile.Kind {
        switch kind {
        case .photo: .photo
        case .video: .video
        case .gif: .gif
        case .voice: .voice
        case .sticker: .sticker
        default: .file
        }
    }

    private static func aspect(of file: ChatFile) -> CGFloat? {
        guard let width = file.width, let height = file.height, height > 0 else { return nil }
        return CGFloat(width) / CGFloat(height)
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

extension ChatPicture {
    /// Its one picture's id; nil for a stack.
    fileprivate var oneID: String? { if case .one(let id) = self { id } else { nil } }
}
