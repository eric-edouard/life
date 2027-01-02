import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// What opens inside the full-screen Ask view (`OutsideThread.ask`).
struct AskPresentation: Identifiable {
    enum Kind {
        case ref(String, origin: String? = nil, client: String? = nil)
        case evidence(String, origin: String? = nil, client: String? = nil)
        case notification(pushId: String, kept: String?, origin: String?, client: String? = nil)
        case voices(selectedRef: String?)
        /// Guessed people, one card after the other: an answer moves on to the next still open.
        case people([String])
    }

    let id = UUID()
    let kind: Kind

    static func ref(_ ref: String, origin: String? = nil, client: String? = nil) -> Self {
        Self(kind: .ref(ref, origin: origin, client: client))
    }

    static func evidence(_ ref: String, origin: String? = nil, client: String? = nil) -> Self {
        Self(kind: .evidence(ref, origin: origin, client: client))
    }

    static func notification(pushId: String, kept: String?, origin: String?, client: String? = nil) -> Self {
        Self(kind: .notification(pushId: pushId, kept: kept, origin: origin, client: client))
    }

    static func people(_ refs: [String]) -> Self { Self(kind: .people(refs)) }

    static func voices(selectedRef: String? = nil) -> Self { Self(kind: .voices(selectedRef: selectedRef)) }
}

/// Full-screen Ask view: clean editorial hierarchy with zero duplicated lines and zero generic icon-disc clutter.
/// Draft Messages open with a spacious chat strip, inline hand-edit/dictation, matter jump link,
/// and floating bottom action bar. Follows `replacedBy` on hand-edits and redrafts. Never auto-opens the keyboard.
struct CardFullScreenView: View {
    let presentation: AskPresentation
    @Environment(LifeStore.self) var life
    @Environment(VaultStore.self) var vault
    @Environment(MessagingStore.self) var messaging
    @Environment(ThreadRequests.self) var cards
    @Environment(ReadStore<PeopleList>.self) var people
    @Environment(ReadStore<LifeLinkRead>.self) private var links
    @Environment(OutsideThreadDoor.self) var door: OutsideThreadDoor?
    @Environment(\.draftFileOpening) var draftFileOpening
    @Environment(\.dismiss) var dismiss

    private var resolution: CardViewResolution {
        get { cards.resolutions[presentation.id] ?? CardViewResolution() }
        nonmutating set { cards.resolutions[presentation.id] = newValue }
    }

    /// Ref backing an `.ref` or `.evidence` presentation, used to look up cached `LifeStore.links[ref]`.
    private var linkRef: String? {
        switch presentation.kind {
        case .ref(let ref, _, _), .evidence(let ref, _, _): ref
        default: nil
        }
    }

    private var fetchedLink: ReadState<LifeLinkRead> {
        linkRef.map { links[$0] } ?? ReadState()
    }

    private var isEvidencePresentation: Bool {
        if case .evidence = presentation.kind { true } else { false }
    }

    @State private var state = CardFullScreenState()
    /// The answers already given when this page opened, those waiting for his computer among them: they never send him
    /// back (`autoReturnToken`).
    @State private var answersBeforeOpening: [AnswerRequest]?
    @State private var earlierDraft: String?

    var isEditingThisDraft: Bool {
        guard let ref = ask?.ref ?? activeRef,
            let edit = cards.draftEdit(in: ask?.requestForOwner?.chatPage)
        else { return false }
        return edit.ref == ref && !edit.isAnsweringCard
    }

    private var notificationOrigin: String? {
        switch presentation.kind {
        case .ref(_, let origin, _), .evidence(_, let origin, _): origin
        default: nil
        }
    }

    private var notificationClient: String? {
        switch presentation.kind {
        case .ref(_, _, let client), .evidence(_, _, let client): client
        default: nil
        }
    }

    private var isOriginAllowed: Bool {
        !PairingStamp(life: notificationOrigin, client: notificationClient).isMismatched(life.pairedLife)
    }

    /// Active ask ref: falls back to `cachedAsk` on frame 0 before `onAppear` runs so already-loaded asks render
    /// immediately, with no spinner.
    private var activeRef: String? {
        guard isOriginAllowed, resolution.phase != .notFound else { return nil }
        return resolution.ref ?? cachedAsk?.ref
    }

    /// The ask a link, a notification or the people row names when it is already cached. Read while drawing: it writes nothing.
    private var cachedAsk: RequestThreadItem? {
        switch presentation.kind {
        case .ref(let ref, _, _):
            cards.askOnAMatter(cards.latestRef(from: ref))
        case .notification(let pushId, let kept, let origin, let client):
            cards.askNamed(
                pushId: pushId, kept: kept, origin: origin, client: client, pairedWith: life.pairedTarget)
        case .people(let refs):
            CardWalk(refs, isOpen: isOpen).flatMap { cards.askOnAMatter($0.ref) }
        default:
            nil
        }
    }

    var ask: RequestThreadItem? {
        guard let activeRef else { return nil }
        // Until `seedInitialAsk` holds it, only the notification itself may carry the card.
        return cards.askOnAMatter(cards.latestRef(from: activeRef))
            ?? (resolution.ref == nil ? cachedAsk : nil)
    }

    /// True when the notification or link is confirmed no longer waiting on the owner, including when a kept card was
    /// removed by a subsequent authoritative thread reconciliation.
    private var isSettled: Bool {
        resolution.phase == .notFound || (activeRef.map { cards.isWithdrawn($0) } ?? false)
    }

    func isOpen(_ ref: String) -> Bool { cards.askOnAMatter(ref)?.isAnswerable == true }

    private var topRightMeta: String? {
        if let walk = state.walk { return walk.counter }
        guard let ask, ask.requestForOwner?.plugin == nil,
            DraftAnswerBar.Aside.replacing(ask.ref, cards: cards, messaging: messaging) == nil
        else { return nil }
        if let deadline = ask.requestForOwner?.deadline {
            return "Due \(deadline.relativeDay(now: life.now()))"
        }
        if ask.requestForOwner?.draft != nil {
            return GlanceCopy.draft
        }
        return nil
    }

    var body: some View {
        switch presentation.kind {
        case .voices(let selectedRef):
            VoicesFullScreenContent(presentationID: presentation.id, initialRef: selectedRef)
                .onAppear { resignKeyboard() }
        case .ref, .evidence, .notification, .people:
            askShell
                .onAppear {
                    resignKeyboard()
                    if answersBeforeOpening == nil {
                        answersBeforeOpening =
                            life.runs.cardAnswers.values.map(\.request) + cards.queued.entries.map(\.request)
                    }
                    let isCard: Bool =
                        if case .evidence = presentation.kind { false } else { true }
                    cards.registerOpenedAsk(id: presentation.id, isCard: isCard)
                    seedInitialAsk()
                }
                .onDisappear {
                    let isStillMounted = door?.fieldPages.contains { $0.what.askID == presentation.id } ?? false
                    guard !isStillMounted else { return }
                    if let ref = ask?.ref ?? activeRef, cards.activeCardAnswer(ref) != nil {
                        cards.setAsideDraftEdit(ref)
                    }
                    cards.closeOpenedAsk(id: presentation.id)
                }
                .task(id: autoReturnToken) { await returnAfterSettling() }
                .onChange(of: activeRef.map(cards.latestRef(from:)), initial: true) { _, latest in
                    guard let latest, latest != resolution.ref else { return }
                    state.tapped = nil
                    state.handoffTapConfirmedAt = nil
                    state.inProgress = AskInProgressState()
                    state.failedReviewFileIDs.removeAll()
                    open(latest)
                }
                .onChange(of: ask?.requestForOwner?.cardVersion) { old, new in
                    if let ref = ask?.ref, old != new {
                        cards.cardVersionChanged(
                            ref, cardVersion: new, hasCalendar: ask?.requestForOwner?.hasCalendar == true)
                    }
                    guard old != nil, old != new else { return }
                    let isRunning = ask.map { life.state(of: .answer(ref: $0.ref)).isRunning } ?? false
                    if !isRunning && autoReturnToken == nil {
                        state.tapped = nil
                    }
                    state.inProgress = AskInProgressState()
                    state.failedReviewFileIDs.removeAll()
                }
                .onChange(of: ask?.isAnswerable) { _, isAnswerable in
                    if isAnswerable == false, let ref = ask?.ref {
                        cards.cardVersionChanged(ref, cardVersion: nil)
                    }
                }
                .onChange(of: cards.readConfirmedAt) { _, confirmedAt in
                    if let tapAt = state.handoffTapConfirmedAt, tapAt != (confirmedAt ?? .distantPast) {
                        state.handoffTapConfirmedAt = nil
                    }
                }
                // A new draft on the same card or on the card that replaced it: the one before stays above it.
                // A remainder card draws its sent bubbles solid above the unsent ones, never as an earlier draft.
                .onChange(of: ask?.requestForOwner?.draft?.bubbleWords ?? state.keptRequest?.draft?.bubbleWords) {
                    old, new in
                    // Its words as he read them, each bubble its own paragraph.
                    if ask?.requestForOwner?.remainderOf == nil, let old, !old.isEmpty, new != nil, old != new {
                        Motion.animate { earlierDraft = old.joined(separator: "\n\n") }
                    }
                }
                .onChange(of: ask?.requestForOwner?.ref, initial: true) {
                    if let ownerRequest = ask?.requestForOwner { state.keptRequest = ownerRequest }
                    if let to = ask?.requestForOwner?.draft?.to { state.keptTo = to }
                }
                .task(id: presentation.id) {
                    await resolveIfNeeded()
                }
                .onChange(of: life.isOutOfReach) { wasOut, isOut in
                    if wasOut, !isOut, fetchedLink.isUnreachable || resolution.phase == .unreachable {
                        resolveCard()
                    }
                }
        }
    }

    /// Non-nil once the user's answer or outgoing send is confirmed done: drives the 1-second settle -> auto-return.
    /// Reads the one shared `cardAnswer` fact, so words sent from the composer and remainder sends go back too. A card he
    /// opened again once answered stays open until he leaves it.
    var autoReturnToken: String? {
        guard let ask, !state.isConfirmingUndo, !isEditingThisDraft else { return nil }
        let answer = life.runs.cardAnswer(on: ask.ref, version: ask.requestForOwner?.cardVersion)
            .flatMap { answersBeforeOpening?.contains($0.request) == false ? $0 : nil }
        let answerOption =
            answer.flatMap { a in
                a.request.options.isEmpty && a.request.note != nil ? AppPillID.somethingElse : a.request.options.first
            }
        let effectiveTapped = state.tapped ?? answerOption
        guard let effectiveTapped else { return nil }
        let ownerRequest = ask.requestForOwner ?? state.keptRequest
        let isSend = ownerRequest?.options.first { $0.id == effectiveTapped }?.outgoing == true
        let answerState = life.state(of: .answer(ref: ask.ref))
        let isScheduled = if case .succeeded(let proof, _) = answerState { proof.scheduledFor != nil } else { false }
        guard isScheduled || answerState.isConfirmed(isSend: isSend) else { return nil }
        return "\(ask.ref):\(effectiveTapped)"
    }

    /// The ask is no longer his: already handled, with the way back.
    private var settledNotice: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            NoticeBlock(
                title: PhoneCopy.alreadyHandled,
                message: PhoneCopy.askNoLongerWaiting,
                isSettled: true,
                mark: .tick
            )
            Button(PhoneCopy.backToChat) { dismiss() }
                .buttonStyle(.pill(.quiet))
        }
        .padding(.top, Metrics.Spacing.xl)
        .arrivesAfterLoading(1)
    }

    /// What the page draws before it has an ask, or in place of one.
    private enum Face {
        case settled, link(LifeLinkRead), unreachable, failed(String), loading
    }

    private var faceWithoutAsk: Face {
        if !isOriginAllowed { return .settled }
        let isFailed = if case .failed = fetchedLink.phase { true } else { false }
        if let link = LifeLinkRead.shownValue(fetchedLink.value, isFailed: isFailed, ref: linkRef) {
            return .link(link)
        }
        if fetchedLink.phase == .unreachable || resolution.phase == .unreachable { return .unreachable }
        if case .failed(let message) = fetchedLink.phase { return .failed(message) }
        if case .failed(let message) = resolution.phase { return .failed(message) }
        if isSettled { return .settled }
        return life.isOutOfReach ? .unreachable : .loading
    }

    /// One shell while it loads and once it has its ask, so what comes rises in where the spinner left.
    private var askShell: some View {
        let ask = isOriginAllowed ? ask : nil
        let isLoading = if ask == nil, case .loading = faceWithoutAsk { true } else { false }
        let cardForSpacing = ask?.requestForOwner ?? ask?.asked ?? state.keptRequest
        let moreItems =
            ask.map { overflowMenuItems(for: $0, card: $0.requestForOwner ?? $0.asked ?? state.keptRequest) } ?? []
        return PageShell(
            trailingLabel: topRightMeta,
            isLoading: isLoading,
            hasActions: ask != nil && cardForSpacing?.isPurchase != true,
            hasTrailing: !moreItems.isEmpty,
            showsDraftPill: !isEvidencePresentation,
            stackSpacing: cardForSpacing?.draft == nil ? Metrics.Spacing.xl : Metrics.Spacing.l,
            trailing: { CardMoreMenu(items: moreItems) },
            content: {
                if let ask {
                    if let card = cardForSpacing, card.isPurchase {
                        PurchaseCard(
                            ask: ask, card: card,
                            vault: BrowserTurnSavedCards(
                                saved: vault.savedCards, additions: { vault.additions }, now: life.now),
                            later: { later(ask, state: state) }, decline: { answer($0, ask: ask, state: state) },
                            pairing: { life.pairedLife },
                            canPay: {
                                life.pairedComputer != nil && !life.isOutOfReach
                                    && !life.state(of: .answer(ref: card.ref)).isRunning
                            },
                            post: { try await life.purchase($0, browser: $1, for: $2) },
                            refresh: { await life.refreshItems() }
                        ).id(card.ref + card.cardVersion)
                    } else if let plugin = cardForSpacing?.plugin {
                        pluginPane(ask, plugin: plugin)
                    } else {
                        askContextPane(ask)
                    }
                } else {
                    paneWithoutAsk
                }
            },
            actions: {
                if let ask, cardForSpacing?.isPurchase != true { askActionsPane(ask).arrivesAfterLoading(3) }
            },
            draftPill: { jump in NewMessagesPill(waiting: .draft, action: jump) }
        )
    }

    @ViewBuilder private var paneWithoutAsk: some View {
        switch faceWithoutAsk {
        case .settled: settledNotice
        case .link(let read):
            FetchedLinkBody(read: read, ref: linkRef, paragraph: .threadBody, allowsVisual: true)
                .padding(.top, Metrics.Spacing.s)
                .arrivesAfterLoading(1)
        case .unreachable: PageLoadNotice.unreachable(isDisabled: resolution.isResolving) { resolveCard() }
        case .failed(let message):
            PageLoadNotice.failed(message, isDisabled: resolution.isResolving) { resolveCard() }
        case .loading: EmptyView()
        }
    }

    /// Top-right ••• menu items (Drop, "No reply needed") while the card is open and not queued or being hand-edited.
    /// A draft's own ••• is its answer bar's (`DraftAnswerBar`): none up here.
    private func overflowMenuItems(for ask: RequestThreadItem, card: RequestForOwner?) -> [CardMoreMenu.Item] {
        guard let card, !card.isPurchase, card.plugin == nil, card.draft == nil, ask.isAnswerable,
            !cards.isQueued(ask.ref),
            !isEditingThisDraft
        else {
            return []
        }
        let look = AskLook(requestForOwner: card)
        let action = life.cardActionState(for: ask.ref, version: ask.requestForOwner?.cardVersion)
        let isAnswered = state.tapped != nil && state.tapped != AnswerPills.later && !ask.isAnswerable
        return look.overflowAnswers.map { option in
            let isOutwardBlocked = life.isOutOfReach && SendTap.isOutwardAction(option, on: card)
            let proofWhy = card.unavailableProofReason(forOption: option.id, failedFileIDs: state.failedReviewFileIDs)
            return CardMoreMenu.Item(
                id: option.id,
                label: look.label(option),
                effect: proofWhy ?? card.effect(for: option, now: life.now()),
                role: card.isDrop(option) ? .destructive : nil,
                isDisabled: action.isRunning || isAnswered || isOutwardBlocked || proofWhy != nil,
                accessibilityID: AID.askAnswer(ask.ref, option.id)
            ) {
                answer(option.id, ask: ask, state: state)
            }
        }
    }

    // MARK: Resolution

    private func seedInitialAsk() {
        switch presentation.kind {
        case .ref, .evidence, .notification:
            if !isOriginAllowed {
                resolution.phase = .notFound
                cards.changeOpenedAsk(id: presentation.id, .clear)
            } else if case .notification(let pushId, let kept, let origin, let client) = presentation.kind,
                let held = life.holdNotifiedAsk(pushId: pushId, kept: kept, origin: origin, client: client)
            {
                open(held.ref)
            } else if let ref = cachedAsk?.ref {
                open(ref)
            } else if case .notification = presentation.kind {
                resolution.isResolving = true
            }
        case .people(let refs):
            state.walk = CardWalk(refs, isOpen: isOpen)
            if let walk = state.walk {
                open(walk.ref)
            } else {
                resolution.phase = .notFound
                cards.changeOpenedAsk(id: presentation.id, .clear)
            }
        case .voices:
            break
        }
    }

    func resolveIfNeeded() async {
        switch presentation.kind {
        case .ref(let ref, let origin, let client), .evidence(let ref, let origin, let client):
            if !isOriginAllowed {
                resolution.phase = .notFound
                return
            }
            let isEvidence: Bool
            if case .evidence = presentation.kind { isEvidence = true } else { isEvidence = false }
            let stamp = PairingStamp(life: origin, client: client)
            let targetLife = origin.flatMap(URL.init(string:)).map { PairingTarget(origin: $0, clientID: client) }
            resolution.isResolving = true
            let result = await LifeLinkRead.resolve(
                ref: ref,
                isEvidence: isEvidence,
                stamp: stamp,
                pairedTarget: { life.pairedTarget },
                pairing: { cards.pairing },
                hasAsk: { cards.askOnAMatter($0) != nil },
                refresh: { await life.refreshItemsChecked() },
                fetch: { target in
                    await life.fetch(target, for: targetLife)
                    let state = links[target]
                    return state.value != nil || state.hasFailed
                }
            )
            applyResolution(result)
            resolution.isResolving = false
        case .notification(let pushId, let kept, let origin, let client):
            // If the card is already held in memory with `kept == nil` (e.g. just resolved by `DraftLandingPage`),
            // skip the redundant targeted `read_pending_owner_requests(pushId)` and reconcile via thread refresh alone.
            let alreadyHeld = kept == nil && activeRef != nil
            resolution.isResolving = resolution.ref == nil
            let result = await life.resolveNotifiedAsk(
                pushId: pushId, kept: kept, origin: origin, client: client,
                skipTargetedRead: alreadyHeld)
            switch result {
            case .ask, .notFound:
                applyResolution(result)
            case .fetched, .unreachable, .failed, .stalePairing:
                if resolution.ref == nil { applyResolution(result) }
            }
            resolution.isResolving = false
        case .voices, .people:
            break
        }
    }

    private func applyResolution(_ result: LifeLinkRead.Resolution) {
        let change = resolution.apply(
            result, link: linkRef, fetched: fetchedLink.value, latest: cards.latestRef(from:))
        if let change { cards.changeOpenedAsk(id: presentation.id, change) }
    }

    /// Shows `ref`, or the newest card that replaced it, and tells the field which ask is open.
    func open(_ ref: String) {
        let latest = cards.latestRef(from: ref)
        if latest != resolution.ref { state.inProgress = AskInProgressState() }
        resolution.phase = .ask(latest)
        cards.changeOpenedAsk(id: presentation.id, .open(latest))
    }

    private func resignKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    // MARK: Editorial Content (Duo two-pane contract: context & proof left; draft & answers right)

    /// A plugin's approval: its tile, the question and its plain rows, never the ordinary card's context.
    private func pluginPane(_ ask: RequestThreadItem, plugin: RequestForOwner.PluginCard) -> some View {
        let question = (ask.requestForOwner?.question ?? ask.question).trimmingCharacters(in: .whitespacesAndNewlines)
        let isQueued = cards.isQueued(ask.ref)
        return PluginCardContent(
            plugin: plugin,
            headline: question.isEmpty ? plugin.name : question,
            state: itemState(of: ask, outcome: outcome(of: ask)),
            stateLine: isQueued
                ? UICopy.queued : ask.isAnswerable ? nil : ThreadRequestPresentation.settledSummary(for: ask)
        )
        .accessibilityValue(isQueued ? UICopy.queued : "")
        .motion(Motion.standard, value: ask.state)
    }

    /// Left pane on iPhone Duo open landscape (and top of the single column in portrait/folded):

    /// question, metadata, context, and supporting proof.
    @ViewBuilder func askContextPane(_ ask: RequestThreadItem) -> some View {
        let ownerRequest = ask.requestForOwner
        // The card as Life has it, else as he was asked it (the read's), else as it stood when he tapped: answered, it
        // keeps its shape with its controls off.
        let card = ownerRequest ?? ask.asked ?? state.keptRequest
        let look = card.map(AskLook.init)
        let title = look?.title(fallback: ask.title) ?? ask.title
        let outcome = outcome(of: ask)
        let itemStatus = itemState(of: ask, outcome: outcome)
        let action = life.cardActionState(for: ask.ref, version: ask.requestForOwner?.cardVersion)
        let isQueued = cards.isQueued(ask.ref)
        let isAnswered = state.tapped != nil && state.tapped != AnswerPills.later && !ask.isAnswerable
        let isInteractive = ask.isAnswerable && !isQueued && !isAnswered && !action.isRunning

        let matterLine: AskHeader.MatterLine? = ask.matterLink(keptRequest: state.keptRequest, fallbackName: "").map {
            matter in
            let source = zoomID(state.zoomScope, "matter-\(matter.id)")
            let displayName = matter.name.isEmpty ? "a matter" : matter.name
            let pageTitle = matter.name.isEmpty ? GlanceCopy.matter : matter.name
            return AskHeader.MatterLine(name: displayName, zoomSource: source) {
                door?.open(
                    .matter(
                        MatterPresentation(
                            matterId: matter.id, title: pageTitle,
                            origin: life.pairedOrigin?.absoluteString,
                            client: life.pairedClientID,
                            pairing: cards.pairing)),
                    zoom: .from(source))
            }
        }

        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            AskHeader(
                requestForOwner: card, keptRequest: state.keptRequest, look: look, title: title, matter: matterLine,
                state: itemStatus,
                line: stateBadgeLine(of: ask, look: look, outcome: outcome, state: state),
                isAnswering: state.tapped != nil && state.tapped != AnswerPills.later,
                ended: endedBlock(of: ask, outcome: outcome, state: state), trouble: outcome
            )
            .arrivesAfterLoading(1)

            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                // What and why first: a draft's reason sits under its title, then its supporting context. On iPhone Duo
                // open landscape (`isDuoSplitPane`), the recipient identity and incoming messages join the left pane with
                // the question while the outgoing draft and answers stay together on the right (SHARED-RULES §9).
                if let card, card.draft != nil {
                    if let visual = card.activeVisual {
                        if !card.question.isEmpty, card.question != title {
                            MarkdownView(text: card.question, isAnswer: true)
                        }
                        RichVisualView(visual: visual)
                        if let target = card.chatPage {
                            let chatSource = zoomID(state.zoomScope, "visualChat")
                            Button {
                                door?.open(
                                    .messaging(
                                        .chatPage(
                                            ChatPagePresentation(
                                                target: target, name: card.head?.name, revealsDraft: true))),
                                    zoom: .from(chatSource)
                                )
                            } label: {
                                HStack(spacing: Metrics.Spacing.xs) {
                                    Text(DraftView.Recipient.of(card).name)
                                        .font(.line)
                                        .foregroundStyle(Palette.muted)
                                    Spacer()
                                    HStack(spacing: Metrics.Spacing.xs) {
                                        Text(PhoneCopy.seeFullChat).font(.line)
                                        Glyph(.open, size: Metrics.Chat.badge)
                                    }
                                    .foregroundStyle(Palette.ai)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .pageZoomSource(chatSource)
                        }
                        if card.hasMatterEndingOption, let why = card.leadContext(beside: title) {
                            MarkdownView(text: why, isAnswer: true)
                        }
                    } else {
                        if let why = card.leadContext(beside: title) {
                            MarkdownView(text: why, isAnswer: true)
                        }
                        DuoDraftContext(requestForOwner: card)
                    }
                    if let earlierDraft, ask.isAnswerable {
                        EarlierDraftRow(words: earlierDraft, face: look?.face, icon: .bubble)
                    }
                    requestContextGallery(for: card, state: state)
                    if let look, ask.isAnswerable || isAnswered || isQueued {
                        askCardBody(requestForOwner: card, look: look, state: state)
                            .disabled(!isInteractive)
                    }
                } else if let ownerRequest, ask.isAnswerable || isAnswered || isQueued {
                    if let visual = ownerRequest.activeVisual {
                        if let lead = ownerRequest.leadQuestion(beside: title, drawsPeople: true) {
                            MarkdownView(text: lead, isAnswer: true)
                        }
                        RichVisualView(visual: visual)
                        if ownerRequest.hasMatterEndingOption, let contextText = ownerRequest.leadContext(beside: title)
                        {
                            MarkdownView(text: contextText, isAnswer: true)
                        }
                    } else {
                        nonDraftLead(requestForOwner: ownerRequest, title: title)
                    }
                    requestContextGallery(for: ownerRequest, state: state)
                    if let look {
                        askCardBody(requestForOwner: ownerRequest, look: look, state: state)
                            .disabled(!isInteractive)
                    }
                    if let handoff = activeHandoff(for: ask, card: ownerRequest), handoff.state == .shown,
                        let surface = ownerRequest.desktopSurface, surface != .unknown
                    {
                        ComputerSurfacePreview(title: handoff.title, surface: surface)
                            .appears(Motion.fade)
                    }
                } else if let card {
                    // Answered: what it was and what raised it, as the card showed it, its answers off.
                    if let visual = card.activeVisual {
                        if let lead = card.leadQuestion(beside: title, drawsPeople: true) {
                            MarkdownView(text: lead, isAnswer: true)
                        }
                        RichVisualView(visual: visual)
                        if card.hasMatterEndingOption, let contextText = card.leadContext(beside: title) {
                            MarkdownView(text: contextText, isAnswer: true)
                        }
                    } else {
                        nonDraftLead(requestForOwner: card, title: title)
                    }
                    requestContextGallery(for: card, state: state)
                    AskLook(requestForOwner: card).body { _ in }.disabled(true)
                } else {
                    if !ask.question.isEmpty, ask.question != title {
                        MarkdownView(text: ask.question, isAnswer: true)
                    }
                    // A closed card read fresh: what raised it, as he saw it when he tapped.
                    if let context = RequestForOwner.context(ask.closed?.context, beyond: [title, ask.question]) {
                        MarkdownView(text: context, isAnswer: true)
                    }
                }
            }
            .arrivesAfterLoading(2)
        }
        .accessibilityValue(isQueued ? UICopy.queued : "")
        .motion(Motion.standard, value: ask.state)
        .motion(Motion.standard, value: action.isRunning)
    }

    /// Right pane on iPhone Duo open landscape (and directly below context in portrait/folded):
    /// outgoing draft words + destination + edit chips + all answers (or queued bar) stay together in one pane so
    /// Send never sits apart from the words it sends (SHARED-RULES §9).

    @ViewBuilder func askActionsPane(_ ask: RequestThreadItem) -> some View {
        askActionsContent(ask, state: state)
    }

    func undoTapped(_ ask: RequestThreadItem) {
        if ask.undoLine?.isEmpty == false, !state.isConfirmingUndo {
            state.isConfirmingUndo = true
        } else {
            state.isConfirmingUndo = false
            state.tapped = nil
            let target = life.pairedLife
            Task { await life.undo(ask.ref, for: target) }
        }
    }

    /// What the header says of his answer (`AnswerOutcome.shown`). A stale live `computerHandoff` result never
    /// lingers in the header once the post-tap refresh confirms the wire handoff is gone.
    func outcome(of ask: RequestThreadItem) -> AnswerOutcome? {
        let action = life.cardActionState(for: ask.ref, version: ask.requestForOwner?.cardVersion)
        let card = ask.requestForOwner ?? ask.asked ?? state.keptRequest
        let isClearedHandoff =
            !action.isRunning && liveAnswerResult(of: ask)?.computerHandoff != nil
            && activeHandoff(for: ask, card: card) == nil
        let live: AnswerOutcome? =
            isClearedHandoff
            ? nil
            : AnswerOutcome.of(
                action, option: state.keptRequest?.options.first { $0.id == state.tapped },
                needs: state.keptRequest?.needs, doneSeenBy: state.keptRequest?.doneSeenBy, now: life.now())
        return AnswerOutcome.shown(live: live, ask: ask)
    }

    private func liveAnswerResult(of ask: RequestThreadItem) -> AnswerResult? {
        if case .succeeded(.answered(let result), _) = life.state(of: .answer(ref: ask.ref)) { return result }
        return nil
    }

    private var isBeforeFirstHandoffRefresh: Bool {
        guard let tapAt = state.handoffTapConfirmedAt else { return false }
        return tapAt == (cards.readConfirmedAt ?? .distantPast)
    }

    func activeHandoff(for ask: RequestThreadItem, card: RequestForOwner?) -> RequestForOwner.ComputerHandoff? {
        guard ask.isAnswerable else { return nil }
        return card?.resolvedComputerHandoff(
            live: liveAnswerResult(of: ask)?.computerHandoff,
            isBeforeFirstRefresh: isBeforeFirstHandoffRefresh)
    }

    func isRequestingHandoff(for ask: RequestThreadItem, card: RequestForOwner?) -> Bool {
        guard ask.isAnswerable, life.state(of: .answer(ref: ask.ref)).isRunning else { return false }
        return card?.options.first { $0.id == state.tapped }?.role == .showOnComputer
    }

    func handoffDetailLine(for ask: RequestThreadItem, card: RequestForOwner?) -> String? {
        activeHandoff(for: ask, card: card)?.nextStep
    }

    func returnAfterSettling() async {
        guard autoReturnToken != nil else { return }
        do {
            try await Task.sleep(for: .seconds(1))
        } catch {
            return
        }
        guard !Task.isCancelled, !state.isConfirmingUndo, !isEditingThisDraft else { return }
        goOn(state: state)
    }
}

struct DuoDraftContext: View {
    let requestForOwner: RequestForOwner
    @Environment(\.isDuoSplitPane) var isDuoSplitPane
    @Environment(OutsideThreadDoor.self) var door

    var body: some View {
        if isDuoSplitPane {
            let openChat: ((String?) -> Void)? = requestForOwner.chatPage.map { target in
                { source in
                    door.open(
                        .messaging(
                            .chatPage(
                                ChatPagePresentation(
                                    target: target, name: requestForOwner.head?.name, revealsDraft: true))),
                        zoom: .of(source))
                }
            }
            if let draftContext = DraftView(
                requestForOwner: requestForOwner, context: .card, section: .context, openChat: openChat)
            {
                draftContext
            }
        }
    }
}
