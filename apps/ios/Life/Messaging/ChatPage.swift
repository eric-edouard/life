import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import NaturalLanguage
import SwiftUI
import Translation
import UIKit

/// Only the visible conversation can claim the room normally used by the tabs.
enum ChatInteraction: PreferenceKey {
    enum Value { case idle, typing, reviewing }
    static let defaultValue = Value.idle

    static func reduce(value: inout Value, nextValue: () -> Value) {
        if value == .idle { value = nextValue() }
    }
}

/// What a chat page opens on: a chat or a person's chats merged, the name its row showed (the head's until the page is
/// read), and the message to open around (a search hit, a link); nil: the newest.
struct ChatPagePresentation: Hashable {
    let target: ChatPageTarget
    var name: String?
    var around: MessageRef?
    /// Since when he waits for it, when another page already loaded for it (`DraftLandingPage`).
    var waitingSince: Date?
    /// Opened from a send request (push or card): reveal the waiting draft at the foot unless he scrolls manually.
    var revealsDraft = false
}

/// A chat page (§10.4), pushed on Messaging over `ChatPageStore`: its own header (`ChatPageBar`), its whole history paged from the
/// bottom, a quiet line before each day, each message as its network draws it, and his long press. Read on open marks
/// it read while its newest shows; scrolled above them, arrivals and Life's draft wait under one pill ("3 new
/// messages", "Draft ready"), the page's one overlay. It scrolls by the thread's rules (`docs/design/thread-scroll-acceptance.md`): at the
/// newest (`ChatPageStore.isAtNewest`) the foot stays in view whatever grows; above it only his finger or a jump moves it.
/// Its own field at the foot (`ChatComposer`) sends into it; his Sends and Life's draft stand last (`ChatPageSends`).
struct ChatPage: View {
    let presentation: ChatPagePresentation
    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(MessagingStore.self) private var messaging
    @Environment(PartyBook.self) private var parties
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.pageID) private var pageID
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.scenePhase) private var scenePhase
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
    /// The newest message drawn when he scrolled up from it: "3 new messages" counts what came after.
    @State private var leftAt: MessageRef?
    /// The message his long press lifted.
    @State private var focus: FocusedMessage?
    /// What he is about to send in the chat's language, over the page until he says yes.
    @State private var review: TranslationReview?
    /// The message just jumped to (a search hit, a quote), tinted a moment so he sees where he landed.
    @State private var flashed: MessageRef?
    /// More than a screen above the foot.
    @State private var isFarUp = false
    /// Keeps what he reads where it is as an earlier page goes in over it, and holds non-rendered scroll tracking.
    @State private var place = ScrollPlace()
    /// When the oldest message drawn was sent: opening draws the newest few alone, and scrolling up draws more (like
    /// `ThreadView`). Held by its time, never as a count of the newest: each message that landed then took one off the
    /// top, and the whole chat hopped by its height.
    @State private var drawnSince: Date?
    /// One-shot reveal for send-request arrival, cancelled immediately on manual scroll.
    @State private var draftReveal: ChatDraftReveal

    @Environment(\.dictationBarRoom) private var dictationBarRoom

    private static let initialWindow = 24
    private static let windowStep = 24
    /// Past this many, a chat left open at its foot draws its newest few alone again, once it is still.
    private static let widestAtRest = 96

    private struct LayoutMetrics: Equatable {
        let bottomInset: CGFloat
        let contentHeight: CGFloat
    }

    private struct ScrollMetrics: Equatable {
        let isNearTop: Bool
        let isFarUp: Bool
        let isAtFoot: Bool
    }

    init(presentation: ChatPagePresentation) {
        self.presentation = presentation
        _draftReveal = State(initialValue: ChatDraftReveal(revealsDraft: presentation.revealsDraft))
    }

    private var page: ChatPageStore { messaging.page(presentation.target) }
    private var chat: ChatPageChat? { page.read.value?.chat }
    private var canDraw: Bool { page.canDraw(around: presentation.around, hasOpened: didOpen) }

    var body: some View {
        // Stacked, so only what is inside comes and goes: the page's own background and composer never fade with it.
        ZStack(alignment: .bottom) {
            content
            TopScrollBlurOverlay(screen: .chat)
            BottomTabBlurOverlay(layer: pageID?.uuidString ?? AppTab.messaging.rawValue)
        }
        .background(Palette.bg.ignoresSafeArea())
        .dictationBarOverFoot()
        .modifier(FollowsDraftReply(target: presentation.target))
        .environment(\.messageTranslationOwner, messaging.list.read.value?.owner)
        // Under the bar, or the composer would lose its own.
        .accessibilityIdentifier(AID.chatPage)
        .modifier(ChatPageHeading(target: presentation.target, name: presentation.name))
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            VStack(spacing: Metrics.Spacing.zero) {
                ChatComposer(target: presentation.target, review: $review).stands(as: "composer")
                CompactTabsSlot(layer: pageID?.uuidString ?? AppTab.messaging.rawValue)
            }
            .padding(.top, Metrics.Spacing.l)
        }
        // Over the composer too, or it would cover the menu's foot.
        .overlay { lifted }
        .overlay {
            if let review { TranslationReviewOverlay(review: review).transition(.opacity) }
        }
        .transformPreference(ChatInteraction.self) {
            [isTopLayer, isReviewing = focus != nil || review != nil] value in
            if !isTopLayer { value = .idle } else if isReviewing { value = .reviewing }
        }
        .background { UIViewRefAnchor { [place] in place.pageView = $0 } }
        .task {
            page.isMessageVisible = { [place] in place.isVisible($0) }
            // Back from another tab, or from another page of this chat: the store is still open.
            guard !didOpen || !page.isOpen else { return }
            didOpen = true
            await page.open(around: presentation.around)
            guard let around = presentation.around else { return }
            if page.isMissing(around) { return door.swap(pageID, for: .ask(.evidence(around.description))) }
            await land(on: around)
        }
        .task(id: pictureIDs) {
            await parties.pictures.want(pictureIDs)
        }
        // A tab switch hides the page without closing it; it closes once no page of this chat is left on the path.
        .onDisappear { messaging.closePages(notIn: door.openChatTargets) }
        .timesFirstRender("chatPage", ready: canDraw, rows: page.shown.count)
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        if let chat, canDraw {
            VStack(spacing: Metrics.Spacing.zero) {
                notices
                if let annotations = chat.annotations, !annotations.isEmpty {
                    PluginAnnotationPills(annotations: annotations) { annotation in
                        door.open(.plugin(.annotation(annotation)), zoom: .system)
                    }
                    .padding(.horizontal, Metrics.Spacing.l)
                    .padding(.vertical, Metrics.Spacing.xs)
                    .readingWidth()
                }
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
                .readingWidth()
                .frame(maxHeight: .infinity, alignment: .top)
                .transition(Motion.replaces)
        } else {
            PageLoading(since: presentation.waitingSince)
        }
    }

    private var heldRow: ChatRow? { messaging.heldRow(presentation.target) }

    /// Out of reach with nothing read: the mark, then what is already known, its row's last message at the foot as its
    /// bubble, and when it opens. Never a blank page.
    private var heldOnly: some View {
        VStack(spacing: Metrics.Spacing.m) {
            Spacer(minLength: 0)
            if let row = heldRow {
                // The message's own words, never the list's "You: …" line.
                TextBubble(
                    text: row.last.preview, look: .of(row.source), isMine: row.last.fromMe)
            }
            Text(
                hostUpdates.isUpdatingComputer
                    ? "This chat opens once your computer finishes updating"
                    : "This chat opens when your computer answers"
            ).font(.line).foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity)
        }
        .padding(.horizontal, Metrics.Spacing.l).padding(.bottom, Metrics.Spacing.xs)
        .readingWidth()
    }

    /// Keep recovery in sight even when the history opens on the newest message.
    private var notices: some View {
        ForEach(page.networkNotices, id: \.source) { notice in
            ChatNetworkNotice(title: notice.title, source: notice.source, reach: notice.reach)
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.vertical, Metrics.Spacing.xs)
                .readingWidth()
                .transition(Motion.appears)
        }
    }

    private func messages(of chat: ChatPageChat) -> some View {
        let days = visibleDays
        let hasUndrawnAbove = firstDrawn > 0
        let dividers = page.unreadDividers
        let pauses = page.pauses
        let side = Metrics.Spacing.l
        let now = life.now()
        let calendar = Calendar.autoupdatingCurrent
        let today = calendar.startOfDay(for: now)
        // What he is sending stands under it and says its own.
        let sends = messaging.sends(presentation.target)
        let last = page.shown.last?.message.id
        let newest = sends.captioned(in: page.shown.lazy.map(\.message))
        // The newest message under a date line of its own: the line opens its room, never all at once. Sent from here,
        // his bubble already had it, and a draft's messages wait for theirs.
        let dated = page.shown.last { !sends.holdsLine(over: $0.message) }.flatMap { newest in
            let id = newest.message.id
            let hasLine = pauses.contains(id) || days.last?.items.first?.id == id
            return hasLine && !sends.stoodIn(for: newest.message) ? id : nil
        }
        return ScrollView {
            // The side room is each row's own: around them all, a scroll to the foot lines the rows up with the screen's
            // edge.
            // Real heights (never a lazy stack's guesses) in a bottom-anchored window so opening and zooming back only
            // lay out the first screen plus buffer, expanding smoothly as he scrolls up.
            VStack(spacing: Metrics.Spacing.zero) {
                if page.hasEarlier || hasUndrawnAbove { reading(page.isReadingEarlier) }
                if page.holdsStart, !hasUndrawnAbove, let first = days.first?.items.first {
                    CallLine(text: chat.startLine(since: first.message.at, calendar: calendar))
                        .padding(.vertical, Metrics.Spacing.l).padding(.horizontal, side)
                }
                ForEach(days) { day in
                    ForEach(day.items) { item in
                        messageItemView(
                            item: item, day: day, chat: chat, dividers: dividers, pauses: pauses,
                            last: last, newest: newest, side: side, now: now, today: today, calendar: calendar)
                    }
                }
                if page.isReadingLater || page.isGoingToNewest { reading(true) }
                // At the foot only while he is there: above, the dots coming and going would move what he reads (the
                // head says who is typing). Nor over what he drafts or sends: each message of it would land above them.
                let typer = showsTyping && !hasOwnAtFoot ? page.typing.first : nil
                typing(typer, in: chat).padding(.horizontal, side).opensRoom(typer != nil, from: .bottom)
                ChatPageSends(target: presentation.target, chat: chat)
                    .padding(.horizontal, side)
                    .onScrollVisibilityChange(threshold: 0.2) { showsSends = $0 }
                    .onDisappear { showsSends = false }
            }
            .scrollTargetLayout()
            .readingWidth()
            // With the field's own room over it, the last message sits 12 pt from the field, as other chat apps' do (the
            // owner, 23 Dec 2026).
            .padding(.bottom, Metrics.Spacing.xs)
            .motion(Motion.standard, value: page.showsHidden)
            .motion(Motion.turn, value: page.arrivals)
            .motion(Motion.turn, value: dated)
            .motion(Motion.turn, value: sends.rested?.activeRef)
            .coordinateSpace(.named(ScrollPlace.content))
            .background { EnclosingScrollView(dismissesKeyboardOnDrag: true) { [place] in place.scroll = $0 } }
        }
        .contentMargins(.top, Metrics.Spacing.l, for: .scrollContent)
        .scrollDismissesKeyboard(.never)
        .scrollPosition($position)
        .onChange(of: messaging.sends(presentation.target).outgoing.map(\.id)) { old, new in
            guard let last = new.last, !old.contains(last) else { return }
            // The bottom anchor already follows the bubble's opening room. A second animated
            // scroll here competes with it. A send from history still explicitly returns to the foot.
            if !page.isAtNewest || !isAtFoot { page.goToFoot() }
        }
        .onChange(of: page.footAsks) {
            isHeadedToFoot = !isAtFoot
            place.clearAnchors()
            Motion.animate(Motion.standard) { position.scrollTo(edge: .bottom) }
        }
        .onChange(of: page.isAtNewest) { _, isAtNewest in
            // With later pages still to read, what they bring is not new.
            leftAt = isAtNewest || page.hasLater ? nil : page.shown.last?.message.id
            if isAtNewest { place.clearAnchors() }
        }
        .onChange(of: page.hasLater) { _, hasLater in
            // Opened further up, all of it now read in: what comes from here on is new.
            if !hasLater, !page.isAtNewest { leftAt = page.shown.last?.message.id }
        }
        // Held again as older ones come in over the few it opened on: held at one of those, it would hold nothing.
        .onChange(of: page.shown.first?.message.id, initial: true) { drawFrom(firstDrawn) }
        .task(id: page.shown.last?.message.id) { await narrowAtRest() }
        // Someone types now: what he sent makes room for it.
        .onChange(of: sends.rested != nil && !page.typing.isEmpty) { _, isTyped in if isTyped { sends.endRest() } }
        // The dots take the room of the draft he sent his own over, and it closes once he looks elsewhere.
        .onChange(of: sends.keepsDraftRoom && showsTyping && !hasOwnAtFoot && !page.typing.isEmpty) { _, isTyped in
            if isTyped { sends.endDraftRoom() }
        }
        .task(id: isTopLayer && scenePhase != .background) {
            guard !isTopLayer || scenePhase == .background else { return }
            if scenePhase != .background {
                do { try await Task.sleep(for: RootView.lookedAway) } catch { return }
            }
            sends.endDraftRoom()
        }
        .onScrollPhaseChange { _, phase in
            place.phase = phase
            if Self.isHis(phase) {
                isHeadedToFoot = false
                draftReveal.noteUserScroll()
            }
            // VoiceOver scrolls with no finger.
            if phase == .interacting || (phase != .idle && UIAccessibility.isVoiceOverRunning) {
                place.hasScrolled = true
                draftReveal.noteUserScroll()
            }
            if phase == .idle { settle() }
            readEarlierIfDue()
        }
        .onScrollGeometryChange(for: ScrollMetrics.self) { geometry in
            let below = Self.belowSight(geometry)
            let height = geometry.containerSize.height
            let farUp = isFarUp ? below > height * 0.75 : below > height
            return ScrollMetrics(
                isNearTop: geometry.contentOffset.y <= height - geometry.contentInsets.top,
                isFarUp: farUp,
                isAtFoot: below <= Metrics.tapTarget
            )
        } action: { _, metrics in
            place.isNearTop = metrics.isNearTop
            readEarlierIfDue()
            if isFarUp != metrics.isFarUp { isFarUp = metrics.isFarUp }
            if isAtFoot != metrics.isAtFoot { footMoved(isInView: metrics.isAtFoot) }
        }
        // Opened at the newest; then the edge he is at stays still.
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
        .defaultScrollAnchor(page.isAtNewest ? .bottom : .top, for: .sizeChanges)
        // Its top is Life's own blur (`EdgeBlur`), never iOS's edge: that one blinked in black once a page had opened.
        .scrollEdgeEffectStyle(.soft, for: .bottom)
        .scrollEdgeEffectHidden(true, for: .top)
        // Someone reacted to a message of his he is looking at.
        .haptic(.impact(weight: .light), trigger: page.reactionsInSight)
        // At the newest the foot sits right over the field. Above the newest, keyboard, media, and incoming layout
        // shifts keep the anchored visible message stationary instead of moving to the foot.
        .onScrollGeometryChange(for: LayoutMetrics.self) { geometry in
            LayoutMetrics(
                bottomInset: geometry.contentInsets.bottom.rounded(),
                contentHeight: geometry.contentSize.height.rounded()
            )
        } action: { _, now in
            if place.phase == .idle,
                ChatScrollAnchor.shouldFollowBottom(
                    isAtNewest: page.isAtNewest, isUserScrolling: Self.isHis(place.phase),
                    isHeadedToFoot: isHeadedToFoot, isFocusedOnMessage: focus != nil)
            {
                place.moveToFoot(over: now.bottomInset)
            } else if !page.isAtNewest, place.phase == .idle, !isHeadedToFoot, focus == nil {
                place.restoreAnchorIfNeeded(validIDs: shownIDs)
            }
            revealDraftIfNeeded()
        }
        .onChange(of: [hasDraft, showsSends, isAtFoot, canDraw], initial: true) {
            revealDraftIfNeeded()
        }
        // When opened around a message near the bottom, clear any trailing `hasLater` cursor as soon as the foot is in view.
        .task(id: isAtFoot && page.hasLater) {
            guard isAtFoot, page.hasLater else { return }
            await page.readLater()
        }
        // Other messages took these ones' place: a new list at its bottom, never this one's offset past their end.
        .id(page.replacements)
        .onChange(of: page.replacements) {
            position = ScrollPosition(idType: MessageRef.self)
            drawFrom(max(0, page.shown.count - Self.initialWindow))
            place.hasScrolled = false
            place.frames = [:]
            place.clearAnchors()
        }
        .scrollDisabled(focus != nil)
        .overlay(alignment: .bottom) { newPill }
    }

    /// One message row with its date/unread dividers, geometry tracking, and read-on-open hook.
    @ViewBuilder private func messageItemView(
        item: ChatDisplayItem, day: ChatDisplayDay, chat: ChatPageChat,
        dividers: Set<MessageRef>, pauses: Set<MessageRef>,
        last: MessageRef?, newest: MessageRef?, side: CGFloat,
        now: Date, today: Date, calendar: Calendar
    ) -> some View {
        let arrives = page.arrivals.contains(item.id)
        let sends = messaging.sends(presentation.target)
        let comesDated =
            item.id == last && !sends.stoodIn(for: item.message)
            || item.message.sentByCard.map(sends.settledDrafts.contains) == true
        let line: AnyTransition = arrives || comesDated ? LineArrival.comes : .identity
        if item.id == day.items.first?.id || pauses.contains(item.id), !sends.holdsLine(over: item.message) {
            DateSeparator(
                day: chatDayOf(day.day, now: now, calendar: calendar),
                time: chatTimeOf(item.message.at, calendar: calendar)
            )
            .appears(line, reduced: .identity)
        }
        if dividers.contains(item.id) {
            UnreadDivider().padding(.horizontal, side).appears(line, reduced: .identity)
        }
        let hasAnimatedMedia = item.message.sticker != nil || item.message.files.contains { $0.kind == .gif }
        let tracksVisibility = item.id == last || item.id == page.reactionOutOfSight?.message
        UnchangedMessageRow(
            item: item,
            chat: chat,
            isFocused: focus?.id == item.id,
            isNewest: item.id == newest, keepsCaption: sends.keepsCaption(of: item.id),
            isHighlighted: flashed == item.id,
            today: today
        ) {
            MessageRow(
                page: page, item: item, chat: chat, isGroup: chat.isGroup,
                pageView: { [place] in place.pageView },
                jump: jump(to:in:),
                focus: { lift($0) }, isFocused: focus?.id == item.id,
                isNewest: item.id == newest, keepsCaption: sends.keepsCaption(of: item.id),
                isHighlighted: flashed == item.id
            )
        }
        .equatable()
        .padding(.horizontal, side)
        .id(item.id)
        .onGeometryChange(for: CGRect.self) {
            $0.frame(in: .named(ScrollPlace.content))
        } action: { [place] frame in
            place.laidOut(
                item.id, at: frame,
                holds: !page.isAtNewest && !isHeadedToFoot && focus == nil && place.phase != .animating,
                validIDs: shownIDs)
        }
        // Read on open & reaction-out-of-sight: only attach a per-frame scroll-visibility observer to the newest row
        // (and any row with an unseen reaction), avoiding O(N) visibility updates on every scroll frame.
        .modifier(
            ConditionalScrollVisibility(isActive: tracksVisibility) { isShown in
                page.noteShown(item.id, isShown)
            }
        )
        .modifier(ConditionalPlaysInSight(isActive: hasAnimatedMedia))
        // Outermost, or the row would only fade in.
        .appears(arrives ? Self.arrival : .identity, reduced: .identity)
    }

    /// Another's message landing at the foot (the owner, 23 Dec 2026).
    private static let arrival = AnyTransition.asymmetric(
        insertion: AnyTransition(MessageArrival()).animation(Motion.turn), removal: .identity)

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

    private var shownIDs: Set<MessageRef> { page.shownIDs }

    /// The foot came into view or left it. Non-user layout shifts never hijack a manual reading position back to bottom.
    private func footMoved(isInView: Bool) {
        isAtFoot = isInView
        let isUserScrolling = Self.isHis(place.phase)
        let next = ChatScrollAnchor.nextIsAtNewest(
            current: page.isAtNewest, isAtFoot: isInView, isUserScrolling: isUserScrolling,
            isHeadedToFoot: isHeadedToFoot)
        page.isAtNewest = next
        if isInView, next {
            isHeadedToFoot = false
            Task { await page.readLater() }
        }
    }

    /// The page rests: down to the foot if he asked for it and it grew on the way, else preserve manual anchor when above.
    private func settle() {
        if isHeadedToFoot, !isAtFoot {
            Motion.animate(Motion.standard) { position.scrollTo(edge: .bottom) }
            return
        }
        if isAtFoot, isHeadedToFoot || page.isAtNewest {
            isHeadedToFoot = false
            page.isAtNewest = true
            place.clearAnchors()
        } else if !isAtFoot {
            page.isAtNewest = false
            place.captureAnchor(validIDs: shownIDs)
        } else {
            place.captureAnchor(validIDs: shownIDs)
        }
        showsTyping = page.isAtNewest
    }

    /// The oldest message drawn, by its place in `page.shown`.
    private var firstDrawn: Int {
        let newest = max(0, page.shown.count - Self.initialWindow)
        guard let drawnSince else { return newest }
        return min(newest, page.shown.firstIndex { $0.message.at >= drawnSince } ?? newest)
    }

    private func drawFrom(_ place: Int) {
        drawnSince = page.shown.indices.contains(place) ? page.shown[place].message.at : nil
    }

    /// Left open at its foot a chat never closes: long after its last message, what is far above goes, in no animation.
    private func narrowAtRest() async {
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
        guard page.isAtNewest, isAtFoot, place.phase == .idle, page.shown.count - firstDrawn > Self.widestAtRest
        else { return }
        drawFrom(page.shown.count - Self.initialWindow)
    }

    /// Something of his stands at the foot: a draft, or what he sends until its messages show.
    private var hasOwnAtFoot: Bool {
        let (sends, reply) = (messaging.sends(presentation.target), DraftReply(life: life, target: presentation.target))
        return !sends.standing.isEmpty || !sends.activeDrafts.isEmpty || sends.rested != nil || reply.writing != nil
            || !reply.openDrafts.isEmpty
    }

    /// The messages drawn, sliced out of `page.days`, preserving day headers and exact item order.
    private var visibleDays: [ChatDisplayDay] {
        let allDays = page.days
        let first = firstDrawn
        guard first > 0 else { return allDays }
        var remaining = page.shown.count - first
        var slice: [ChatDisplayDay] = []
        for day in allDays.reversed() {
            if remaining <= 0 { break }
            if day.items.count <= remaining {
                slice.append(day)
                remaining -= day.items.count
            } else {
                let tail = Array(day.items.suffix(remaining))
                slice.append(ChatDisplayDay(day: day.day, items: tail))
                remaining = 0
            }
        }
        return slice.reversed()
    }

    private var visibleItemIDs: [MessageRef] {
        page.shown[firstDrawn...].map(\.message.id)
    }

    /// The page before the oldest held, by the thread's rule: only near the top, once he scrolled, never under his finger
    /// and never while an earlier prepend is still waiting for its layout shift.
    private func readEarlierIfDue() {
        guard place.isNearTop, place.hasScrolled, place.phase != .interacting, !place.isWaitingForPrependLayout
        else { return }
        if firstDrawn > 0 {
            Task {
                await place.keep {
                    drawFrom(max(0, firstDrawn - Self.windowStep))
                } order: {
                    visibleItemIDs
                }
            }
            return
        }
        guard page.hasEarlier, !page.isReadingEarlier else { return }
        Task {
            await place.keep {
                await page.readEarlier()
                drawFrom(max(0, firstDrawn - Self.windowStep))
            } order: {
                visibleItemIDs
            }
        }
    }

    /// The message his long press lifted, with its reaction bar and menu.
    @ViewBuilder private var lifted: some View {
        if let focus {
            MessageFocus(focus) { lift(nil) }.transition(.opacity)
        }
    }

    /// Lifts a message on his long press, or puts it back.
    private func lift(_ message: FocusedMessage?) {
        Motion.animate(Motion.rise) { focus = message }
    }

    /// Who is typing, as a bubble of dots at the foot: with the typer's face in a group.
    @ViewBuilder private func typing(_ typer: String?, in chat: ChatPageChat) -> some View {
        if let typer {
            HStack(alignment: .bottom, spacing: Metrics.Spacing.s) {
                if chat.isGroup { Face(name: typer, kind: nil, size: Metrics.Chat.headFace) }
                MessageBubble(tone: .theirs, look: .of(chat.networks.first)) { TypingDots() }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, Metrics.Spacing.row)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(page.typing.formatted(.list(type: .and))) typing")
            .transition(Motion.appears)
        }
    }

    /// What waits out of his sight: arrivals first (a draft stands right under them), then a reaction to a message of
    /// his, then a draft; a screen up with nothing new, the way back down. Nil: nothing to say.
    private var waiting: NewMessagesPill.Waiting? {
        let count = page.isAtNewest ? 0 : leftAt.map(page.newCount(after:)) ?? 0
        switch ChatDraftReveal.waitingPill(
            newMessagesCount: count,
            reactionKey: page.reactionOutOfSight?.key,
            hasDraft: hasDraft,
            showsSends: showsSends,
            isAtFoot: isAtFoot,
            isAtNewest: page.isAtNewest,
            isHeadedToFoot: isHeadedToFoot,
            isFarUp: isFarUp
        ) {
        case .messages(let n): return .messages(n)
        case .reaction(let key): return .reaction(key)
        case .draft: return .draft
        case .nothing: return .nothing
        case nil: return nil
        }
    }

    /// Reveals a waiting draft on send-request arrival (including delayed drafts and late layout) by reusing the
    /// chat's existing foot jump, while yielding immediately to any manual scroll.
    private func revealDraftIfNeeded() {
        guard canDraw, !isHeadedToFoot else { return }
        if draftReveal.shouldJumpToDraft(
            hasDraft: hasDraft,
            showsSends: showsSends,
            isAtFoot: isAtFoot,
            hasScrolled: place.hasScrolled,
            isUserScrolling: Self.isHis(place.phase),
            isFocusedOnMessage: focus != nil
        ) {
            page.goToFoot()
        }
    }

    private var newPill: some View {
        let waiting = focus == nil ? waiting : nil
        return GlassEffectContainer {
            if let waiting {
                NewMessagesPill(waiting: waiting) {
                    if case .reaction = waiting, let on = page.reactionOutOfSight?.message {
                        Task { await land(on: on) }
                    } else {
                        page.goToFoot()
                    }
                }
                .padding(.bottom, Metrics.Spacing.m + dictationBarRoom)
                .appears(AnyTransition(GlassTravel(edge: .bottom)))
            }
        }
        .motion(Motion.toast, value: waiting)
        .motion(Motion.toast, value: dictationBarRoom)
    }

    /// A draft waits at the foot: not one he discarded or is sending, nor one open in the field.
    private var hasDraft: Bool { DraftReply(life: life, target: presentation.target).hasWaitingDraft }

    // MARK: Acts

    /// A reply's quote: to its message, held or read around it; on a merged page, in its own chat's page.
    private func jump(to message: MessageRef, in chat: ChatRef) {
        if page.messages.contains(where: { $0.id == message }) {
            Task { await land(on: message) }
        } else if let there = page.target.pageAround(in: chat) {
            door.open(
                .messaging(.chatPage(ChatPagePresentation(target: there, around: message))),
                zoom: .system)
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
        if let index = page.shown.firstIndex(where: { $0.message.id == message }) {
            if index - 6 < firstDrawn { drawFrom(max(0, index - 6)) }
        }
        try? await Task.sleep(for: .milliseconds(80))
        isHeadedToFoot = false
        place.clearAnchors()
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
        let shown = chat.face.pictureID.map { [$0] } ?? []
        if !chat.isGroup { return shown }
        return Set(shown + page.groupSenderPictureIDs).sorted()
    }

    typealias Item = ChatDisplayItem
}

/// Skips re-evaluating `MessageRow.body` for unchanged rows when `ChatPage.body` updates (e.g. jump pill or focus).
private struct UnchangedMessageRow<Content: View>: View, Equatable {
    let item: ChatPage.Item
    let chat: ChatPageChat
    let isFocused: Bool
    let isNewest: Bool
    let keepsCaption: Bool
    let isHighlighted: Bool
    let today: Date
    @ViewBuilder let content: () -> Content

    var body: some View { content() }

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.item == b.item && a.chat == b.chat && a.isFocused == b.isFocused && a.isNewest == b.isNewest
            && a.keepsCaption == b.keepsCaption && a.isHighlighted == b.isHighlighted && a.today == b.today
    }
}

/// Applies `PlaysInSight` only to rows that contain animated media (stickers or GIFs) so plain text bubbles never
/// invalidate on scroll visibility changes, and lifted copies in `MessageFocus` keep `\.isInSight == true`.
private struct ConditionalPlaysInSight: ViewModifier {
    let isActive: Bool

    @ViewBuilder func body(content: Content) -> some View {
        if isActive {
            content.modifier(PlaysInSight())
        } else {
            content
        }
    }
}

/// Attaches `.onScrollVisibilityChange` only to rows that actually need read-on-open or unseen-reaction tracking. Behind
/// the row, never around it: the newest row, no longer the newest, was made again, its picture with it.
private struct ConditionalScrollVisibility: ViewModifier {
    let isActive: Bool
    let action: (Bool) -> Void

    func body(content: Content) -> some View {
        content.background { if isActive { Color.clear.onScrollVisibilityChange(threshold: 0.5, action) } }
    }
}
