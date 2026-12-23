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
/// it read while its newest shows; scrolled above them, arrivals and Life's draft wait under one pill ("3 new", "Draft
/// ready"), the page's one overlay. It scrolls by the thread's rules (`docs/design/thread-scroll-acceptance.md`): at the
/// newest (`ChatPageStore.isAtNewest`) the foot stays in view whatever grows; above it only his finger or a jump moves it.
/// Its own field at the foot (`ChatComposer`) sends into it; his Sends and Life's draft stand last (`ChatPageSends`).
struct ChatPage: View {
    let presentation: ChatPagePresentation
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var didOpen = false
    @State private var position = ScrollPosition(idType: MessageRef.self)
    /// The foot is in view above the field, as the geometry has it.
    @State private var isAtFoot = true
    /// On its way down because he asked: it lands at the foot even if that grew meanwhile.
    @State private var isHeadedToFoot = false
    /// Any of his Sends or Life's drafts shows.
    @State private var showsSends = false
    /// The typing bubble's room at the foot: settled only when the page rests, so it never comes or goes under his
    /// finger, and never while he reads above.
    @State private var showsTyping = true
    /// The newest message drawn when he scrolled up from it: "3 new" counts what came after.
    @State private var leftAt: MessageRef?
    /// The message his long press lifted.
    @State private var focus: FocusedMessage?
    /// The message just jumped to (a search hit, a quote), tinted a moment so he sees where he landed.
    @State private var flashed: MessageRef?
    /// How the page moves now: the pinned day shows only while it does, as WhatsApp's.
    @State private var phase = ScrollPhase.idle
    /// He scrolled since the page opened: before that no earlier page is read.
    @State private var hasScrolled = false
    /// Within a screen of the oldest message held: the page before it is due.
    @State private var isNearTop = false
    /// The oldest message held as an earlier page was asked: it stays where he sees it as that page goes in over it.
    @State private var prependAnchor: MessageRef?
    /// The visible top, under the bar, in the content's space: where a pinned day pill sits.
    @State private var visibleTop = VisibleTop()

    private var page: ChatPageStore { life.messaging.page(presentation.target) }
    /// The chats Messaging's path still shows a page of.
    private var shownTargets: Set<ChatPageTarget> {
        Set(door.messagingPath.compactMap { if case .chatPage(let shown) = $0.what { shown.target } else { nil } })
    }
    private var chat: ChatPageChat? { page.read.value?.chat }
    private var canDraw: Bool { page.canDraw(around: presentation.around, hasOpened: didOpen) }

    /// His field under the page (§10.5), with transparent top room so iOS 26's `.soft` edge blur extends higher.
    private var composer: some View {
        ChatComposer(target: presentation.target)
            .padding(.top, Metrics.Spacing.l)
    }

    var body: some View {
        // Stacked, so only what is inside comes and goes: the page's own background and composer never fade with it.
        ZStack { content }
            .background(Palette.bg.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.hidden, for: .tabBar)
            .modifier(ChatPageHeading(target: presentation.target, name: presentation.name))
            .modifier(FollowsDraftReply(target: presentation.target))
            .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { composer }
            .task {
                // Back from another tab, or from another page of this chat: the store is still open.
                guard !didOpen || !page.isOpen else { return }
                didOpen = true
                await page.open(around: presentation.around)
                if let around = presentation.around { await land(on: around) }
            }
            .task(id: pictureIDs) {
                await life.parties.pictures.want(pictureIDs)
            }
            // A tab switch hides the page without closing it; it closes once no page of this chat is left on the path.
            .onDisappear { life.messaging.closePages(notIn: shownTargets) }
            .timesFirstRender("chatPage", ready: canDraw, rows: page.shown.count)
            .accessibilityIdentifier(AID.chatPage)
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        if let chat, canDraw {
            VStack(spacing: Metrics.Spacing.zero) {
                notices
                messages(of: chat)
            }
            .transition(Motion.replaces)
            .task(id: chat.networks) {
                if chat.networks.count > 1 { await life.messaging.readListFirst(on: .messaging) }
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

    private var heldRow: ChatRow? { life.messaging.heldRow(presentation.target) }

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
        return ScrollView {
            LazyVStack(spacing: Metrics.Spacing.zero, pinnedViews: .sectionHeaders) {
                if page.hasEarlier { reading(page.isReadingEarlier) }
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
                            .modifier(
                                PrependAnchorTracker(
                                    isAnchor: item.id == prependAnchor && !page.isAtNewest, space: DayPill.content,
                                    onShift: keepPlace(grown:))
                            )
                            // Read on open: every bubble reports, so an arrival off screen is never taken as seen.
                            .onScrollVisibilityChange(threshold: 0.5) { isShown in
                                Task { await page.shows(item.id, isShown) }
                            }
                        }
                    } header: {
                        DayPill(
                            day: chatDayOf(day.day, now: life.now(), calendar: .autoupdatingCurrent),
                            visibleTop: visibleTop, isScrolling: phase.isScrolling)
                    }
                }
                if page.hasLater { reading(page.isReadingLater) }
                // At the foot only while he is there: above, the dots coming and going would move what he reads (the
                // head says who is typing).
                if showsTyping { typing(in: chat) }
                ChatPageSends(target: presentation.target, chat: chat)
                    .onScrollVisibilityChange(threshold: 0.2) { showsSends = $0 }
                    .onDisappear { showsSends = false }
            }
            .scrollTargetLayout()
            .padding(.horizontal, Metrics.Spacing.l)
            // The thread's own inset at its foot (`thread.gutter`), under the same room over the field.
            .padding(.bottom, Metrics.Spacing.l)
            .motion(Motion.standard, value: page.showsHidden)
            .coordinateSpace(.named(DayPill.content))
        }
        .contentMargins(.top, Metrics.Spacing.l, for: .scrollContent)
        .scrollDismissesKeyboard(.interactively)
        .scrollPosition($position)
        .onChange(of: life.messaging.sends(presentation.target).outgoing.map(\.id)) { old, new in
            guard let last = new.last, !old.contains(last) else { return }
            page.goToFoot()
        }
        .onChange(of: page.footAsks) {
            isHeadedToFoot = !isAtFoot
            Motion.animate(Motion.standard) { position.scrollTo(edge: .bottom) }
        }
        .onChange(of: page.isAtNewest) { _, isAtNewest in
            // With later pages still to read, what they bring is not new.
            leftAt = isAtNewest || page.hasLater ? nil : page.shown.last?.message.id
        }
        .onScrollPhaseChange { _, phase in
            self.phase = phase
            if Self.isHis(phase) { isHeadedToFoot = false }
            if phase == .interacting { grabbed() }
            if phase == .idle { settle() }
            readEarlierIfDue()
        }
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.contentOffset.y <= geometry.containerSize.height - geometry.contentInsets.top
        } action: { _, isNear in
            isNearTop = isNear
            readEarlierIfDue()
        }
        // A page that added nothing to see leaves him near the top: the one before it is due at once.
        .onChange(of: page.earlierCursor) { if page.shown.first?.message.id == prependAnchor { readEarlierIfDue() } }
        // In the content's space: a short chat's bottom anchoring pads the top inset, which alone would hide its day pill.
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top
        } action: { _, top in
            visibleTop.minY = top
        }
        // Opened at the newest; then the edge he is at stays still.
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
        .defaultScrollAnchor(page.isAtNewest ? .bottom : .top, for: .sizeChanges)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .onScrollGeometryChange(for: Bool.self) { geometry in
            Self.belowSight(geometry) <= Metrics.tapTarget
        } action: { _, isAtFoot in
            footMoved(isInView: isAtFoot)
        }
        // At the newest the foot sits right over the field. A page zooming open is laid out before its field has its
        // height, so where it first lands can hide the draft under the field or leave a gap: put right as soon as seen,
        // and only until his first scroll.
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            Self.belowSight(geometry).rounded()
        } action: { _, off in
            let opens: Bool = !hasScrolled && phase == .idle && page.isAtNewest && focus == nil
            if off != 0, opens { position.scrollTo(edge: .bottom) }
        }
        // Other messages took these ones' place: a new list at its bottom, never this one's offset past their end.
        .id(page.replacements)
        .onChange(of: page.replacements) {
            position = ScrollPosition(idType: MessageRef.self)
            (hasScrolled, prependAnchor) = (false, nil)
        }
        .scrollDisabled(focus != nil)
        .overlay(alignment: .bottom) { newPill }
        .overlay { lifted }
        .coordinateSpace(.named(Self.space))
    }

    /// The room kept at an edge with more to read, the same while it is read: a spinner never moves the messages.
    private func reading(_ isReading: Bool) -> some View {
        ZStack { if isReading { Spinner(size: .small) } }
            .frame(maxWidth: .infinity).frame(height: Metrics.tapTarget)
    }

    /// How much of the messages is still under the field; less than none past their end. `visibleRect` runs on under the
    /// field: its inset is not in view.
    nonisolated private static func belowSight(_ geometry: ScrollGeometry) -> CGFloat {
        geometry.contentSize.height - (geometry.visibleRect.maxY - geometry.contentInsets.bottom)
    }

    /// A finger on the page, or its fling.
    private static func isHis(_ phase: ScrollPhase) -> Bool {
        switch phase {
        case .tracking, .interacting, .decelerating: true
        case .idle, .animating: false
        }
    }

    /// The foot came into view or left it. Only his finger takes him from the newest.
    private func footMoved(isInView: Bool) {
        isAtFoot = isInView
        if isInView {
            isHeadedToFoot = false
            prependAnchor = nil
            page.isAtNewest = true
            Task { await page.readLater() }
        } else if Self.isHis(phase) {
            page.isAtNewest = false
        }
    }

    /// The page rests: down to the foot if he asked for it and it grew on the way, else where it stands is where he is.
    private func settle() {
        if isHeadedToFoot, !isAtFoot {
            Motion.animate(Motion.standard) { position.scrollTo(edge: .bottom) }
            return
        }
        page.isAtNewest = isAtFoot
        showsTyping = isAtFoot
    }

    /// His finger took the page.
    private func grabbed() {
        hasScrolled = true
        if !page.isReadingEarlier { prependAnchor = nil }
    }

    /// The page before the oldest held, by the thread's rule: only near the top, once he scrolled, never under his finger.
    private func readEarlierIfDue() {
        guard isNearTop, hasScrolled, phase != .interacting, page.hasEarlier, !page.isReadingEarlier else { return }
        prependAnchor = page.shown.first?.message.id
        Task { await page.readEarlier() }
    }

    /// An earlier page went in over him, or its rows took their real heights: he stays on what he reads.
    private func keepPlace(grown: CGFloat) {
        visibleTop.minY = max(0, visibleTop.minY + grown)
        position.scrollTo(y: visibleTop.minY)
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
            .padding(.top, Metrics.Spacing.row)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(page.typing.formatted(.list(type: .and))) typing")
            .transition(Motion.appears)
        }
    }

    /// Above the newest, what waits at the foot: arrivals first (a draft stands right under them), else a draft out of
    /// his sight.
    private var newPill: some View {
        let count = leftAt.map(page.shownCount(after:)) ?? 0
        let isShown = !page.isAtNewest && focus == nil && (count > 0 || (hasDraft && !showsSends))
        return GlassEffectContainer {
            if isShown {
                NewMessagesPill(count: count > 0 ? count : nil) { page.goToFoot() }
                    .padding(.bottom, Metrics.Spacing.m)
                    .appears(AnyTransition(GlassTravel(edge: .bottom)))
            }
        }
        .motion(Motion.standard, value: count)
        .motion(Motion.toast, value: isShown)
    }

    /// A draft waits at the foot: not one he discarded or is sending, nor one open in the field.
    private var hasDraft: Bool { DraftReply(life: life, target: presentation.target).hasWaitingDraft }

    // MARK: Acts

    /// A reply's quote: to its message, held or read around it; on a merged page, in its own chat's page.
    private func jump(to message: MessageRef, in chat: ChatRef) {
        if page.messages.contains(where: { $0.id == message }) {
            Task { await land(on: message) }
        } else if let there = page.target.pageAround(in: chat) {
            door.open(.chatPage(ChatPagePresentation(target: there, around: message)))
        } else {
            Task {
                await page.open(around: message, isJump: true)
                if page.messages.contains(where: { $0.id == message }) { await land(on: message) }
            }
        }
    }

    /// To `message`, centred, once its page has drawn (a scroll asked before the list exists lands nowhere), then a
    /// wash on it once the scroll has settled, held 1.5 s and faded (a cross-fade, so the same under Reduce Motion).
    private func land(on message: MessageRef) async {
        try? await Task.sleep(for: .milliseconds(80))
        isHeadedToFoot = false
        page.isAtNewest = false  // a jump leaves the foot; near it, the page says so once it rests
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

    /// The pictures the page shows: the chat's own or its people's, and each group sender's.
    private var pictureIDs: [String] {
        guard let chat else { return [] }
        let senders = page.messages.compactMap { message -> String? in
            if case .one(let id)? = message.sender?.picture { return id }
            return nil
        }
        let shown: [String] =
            switch chat.picture {
            case .one(let id)?: [id]
            case .stack(let ids, _)?: ids
            case nil: []
            }
        return Set(shown + (chat.isGroup ? senders : [])).sorted()
    }

    typealias Item = ChatDisplayItem
}
