import LifeConnector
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
struct AskFullScreenView: View {
    let presentation: AskPresentation
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.dismiss) private var dismiss

    @State private var resolvedRef: String?
    @State private var isLoading = false
    @State private var isNotFound = false
    @State private var isUnreachable = false
    @State private var resolveError: String?

    /// Ref backing an `.ref` or `.evidence` presentation, used to look up cached `LifeStore.links[ref]`.
    private var linkRef: String? {
        switch presentation.kind {
        case .ref(let ref, _, _), .evidence(let ref, _, _): ref
        default: nil
        }
    }

    private var fetchedLink: ReadState<LifeLinkRead> {
        linkRef.flatMap { life.links[$0] } ?? ReadState()
    }

    private var isEvidencePresentation: Bool {
        if case .evidence = presentation.kind { true } else { false }
    }

    @State private var words = ""
    @State private var isConfirmingUndo = false
    /// The option his tap answered (`AnswerPills.later` for Later): its pill spins, then settles.
    @State private var tapped: String?
    @State private var rated: Reaction?
    @State private var isRatingClosed = false
    @State private var earlierDraft: String?
    @State private var keptDecision: Decision?
    @State private var keptTo: String?
    @State private var quickEdits = DraftChangeSection.QuickEdits()
    /// Going through guessed people: where he is in the list he opened.
    @State private var walk: PeopleWalk?

    private var isEditingThisDraft: Bool {
        guard let ref = ask?.ref ?? activeRef else { return false }
        return life.asks.draftEdit?.ref == ref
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
        if let client = notificationClient {
            return DecisionNotification.isOf(
                life: notificationOrigin, client: client, pairedWith: life.pairedOrigin, clientID: life.pairedClientID)
        }
        guard let origin = notificationOrigin else { return true }
        return DecisionNotification.isOf(life: origin, pairedWith: life.pairedOrigin)
    }

    /// Active ask ref: falls back directly to cached `life.asks` / `cachedNotifiedAsk` on frame 0 before `onAppear`
    /// runs so already-loaded asks render immediately with zero skeleton flash.
    private var activeRef: String? {
        guard isOriginAllowed, !isNotFound else { return nil }
        if let resolvedRef { return resolvedRef }
        switch presentation.kind {
        case .ref(let ref, _, _):
            let latest = life.asks.latestRef(from: ref)
            return life.asks.ask(latest) != nil ? latest : nil
        case .notification(let pushId, let kept, let origin, let client):
            return life.cachedNotifiedAsk(
                pushId: pushId, kept: kept, origin: origin, client: client, clearNaming: false)?.ref
        default:
            return nil
        }
    }

    private var ask: ThreadAsk? { activeRef.flatMap { life.asks.ask(life.asks.latestRef(from: $0)) } }

    /// True when the notification or link is confirmed no longer waiting on the owner, including when a kept card was
    /// removed by a subsequent authoritative thread reconciliation.
    private var isSettled: Bool {
        isNotFound || (activeRef.map { life.asks.isWithdrawn($0) } ?? false)
    }

    private func isOpen(_ ref: String) -> Bool { life.asks.ask(ref)?.isAnswerable == true }

    private var topRightMeta: String? {
        if let walk { return walk.counter }
        guard let ask else { return nil }
        if let deadline = ask.decision?.deadline {
            return deadline.relativeDay(now: life.now())
        }
        if ask.decision?.draft != nil {
            return "Draft"
        }
        return nil
    }

    var body: some View {
        switch presentation.kind {
        case .voices(let selectedRef):
            PageShell(trailingLabel: "Voices") {
                VoicesFullScreenContent(presentationID: presentation.id, initialRef: selectedRef)
            }
            .onAppear { resignKeyboard() }
        case .ref, .evidence, .notification, .people:
            askShell
                .onAppear {
                    resignKeyboard()
                    let isCard: Bool =
                        if case .evidence = presentation.kind { false } else { true }
                    life.asks.registerOpenedAsk(id: presentation.id, isCard: isCard)
                    seedInitialAsk()
                }
                .onDisappear {
                    life.asks.closeOpenedAsk(id: presentation.id)
                    if isEditingThisDraft { life.asks.cancelDraftEdit() }
                }
                .task(id: autoReturnToken) {
                    guard autoReturnToken != nil else { return }
                    try? await Task.sleep(for: .seconds(1))
                    guard !Task.isCancelled, !isConfirmingUndo, !isEditingThisDraft else { return }
                    goOn()
                }
                .onChange(of: activeRef.map(life.asks.latestRef(from:)), initial: true) { _, latest in
                    guard let latest, latest != resolvedRef else { return }
                    tapped = nil
                    open(latest)
                }
                // A new draft on the same card or on the card that replaced it: the one before stays above it.
                .onChange(of: ask?.decision?.draft?.text ?? keptDecision?.draft?.text) { old, new in
                    if let old, new != nil, old != new { Motion.animate { earlierDraft = old } }
                }
                .onChange(of: ask?.decision?.ref, initial: true) {
                    if let decision = ask?.decision { keptDecision = decision }
                    if let to = ask?.decision?.draft?.to { keptTo = to }
                }
                .onChange(of: ask.map(hasRating) ?? false, initial: true) { _, showing in
                    if showing, let ref = ask?.ref { life.keepRatingOffered(on: ref) }
                }
                .task(id: presentation.id) {
                    await resolveIfNeeded()
                }
                .onChange(of: life.isOutOfReach) { wasOut, isOut in
                    if wasOut && !isOut && (fetchedLink.isUnreachable || isUnreachable) {
                        Task { await resolveIfNeeded() }
                    }
                }
        }
    }

    /// Non-nil once the user's answer or outgoing send is confirmed done: drives the 1-second settle -> auto-return.
    private var autoReturnToken: String? {
        guard let ask, let tapped, !isConfirmingUndo, !isEditingThisDraft else { return nil }
        let decision = ask.decision ?? keptDecision
        let isSend = decision?.options.first { $0.id == tapped }?.outgoing == true
        guard life.state(of: .answer(ref: ask.ref)).isConfirmed(isSend: isSend) else { return nil }
        return "\(ask.ref):\(tapped)"
    }

    private var askShell: some View {
        PageShell(
            trailingLabel: topRightMeta
        ) {
            if !isOriginAllowed {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    NoticeBlock(
                        title: "Already handled",
                        message: "This ask is no longer waiting on you.",
                        isSettled: true,
                        mark: .tick
                    )
                    Button("Back to chat") { dismiss() }
                        .buttonStyle(.pill(.quiet))
                }
                .padding(.top, Metrics.Spacing.xl)
            } else if let ask {
                askBody(ask)
            } else if let fetched = fetchedLink.value {
                FetchedLinkBody(read: fetched, paragraph: .threadBody)
                    .padding(.top, Metrics.Spacing.s)
            } else if fetchedLink.phase == .unreachable || isUnreachable {
                PageLoadNotice.unreachable(isDisabled: isLoading) { Task { await resolveIfNeeded() } }
            } else if case .failed(let message) = fetchedLink.phase {
                PageLoadNotice.failed(message, isDisabled: isLoading) { Task { await resolveIfNeeded() } }
            } else if let resolveError {
                PageLoadNotice.failed(resolveError, isDisabled: isLoading) { Task { await resolveIfNeeded() } }
            } else if isSettled {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    NoticeBlock(
                        title: "Already handled",
                        message: "This ask is no longer waiting on you.",
                        isSettled: true,
                        mark: .tick
                    )
                    Button("Back to chat") { dismiss() }
                        .buttonStyle(.pill(.quiet))
                }
                .padding(.top, Metrics.Spacing.xl)
            } else {
                PageLoadingSkeleton(kind: isEvidencePresentation ? .evidence : .ask)
            }
        }
    }

    // MARK: Resolution

    private func seedInitialAsk() {
        switch presentation.kind {
        case .ref(let ref, _, _):
            if !isOriginAllowed {
                isNotFound = true
                life.asks.clearOpenedAsk(id: presentation.id)
            } else if life.asks.ask(life.asks.latestRef(from: ref)) != nil {
                open(ref)
            }
        case .evidence(_, _, _):
            if !isOriginAllowed {
                isNotFound = true
                life.asks.clearOpenedAsk(id: presentation.id)
            }
        case .notification(let pushId, let kept, let origin, let client):
            if let cached = life.cachedNotifiedAsk(pushId: pushId, kept: kept, origin: origin, client: client) {
                open(cached.ref)
            } else {
                isLoading = true
            }
        case .people(let refs):
            walk = PeopleWalk(refs, isOpen: isOpen)
            if let walk {
                open(walk.ref)
            } else {
                isNotFound = true
                life.asks.clearOpenedAsk(id: presentation.id)
            }
        case .voices:
            break
        }
    }

    private func resolveIfNeeded() async {
        switch presentation.kind {
        case .ref(let ref, let origin, let client), .evidence(let ref, let origin, let client):
            if !isOriginAllowed {
                isNotFound = true
                return
            }
            let isEvidence: Bool
            if case .evidence = presentation.kind { isEvidence = true } else { isEvidence = false }
            let targetOrigin = origin.flatMap(URL.init(string:))
            isLoading = true
            let result = await LifeLinkRead.resolve(
                ref: ref,
                isEvidence: isEvidence,
                origin: origin,
                pairedOrigin: { life.pairedOrigin },
                pairing: { life.asks.pairing },
                hasAsk: { life.asks.ask($0) != nil },
                refresh: { await life.refreshItemsChecked() },
                fetch: { target in
                    await life.fetch(target, at: targetOrigin, clientID: client)
                    let state = life.links[target]
                    return state?.value != nil || state?.hasFailed == true
                }
            )
            applyResolution(result)
            isLoading = false
        case .notification(let pushId, let kept, let origin, let client):
            isLoading = resolvedRef == nil
            let result = await life.resolveNotifiedAsk(pushId: pushId, kept: kept, origin: origin, client: client)
            switch result {
            case .ask, .notFound:
                applyResolution(result)
            case .fetched, .unreachable, .failed, .stalePairing:
                if resolvedRef == nil { applyResolution(result) }
            }
            isLoading = false
        case .voices, .people:
            break
        }
    }

    private func applyResolution(_ result: LifeLinkRead.Resolution) {
        switch result {
        case .ask(let found):
            open(found)
            isUnreachable = false
            resolveError = nil
            isNotFound = false
        case .fetched:
            if let fetched = fetchedLink.value, !fetched.isMissing {
                if case .ref(let ref, _, _) = presentation.kind {
                    life.asks.markOpenedAsEvidence(id: presentation.id, ref: ref)
                } else if case .evidence(let ref, _, _) = presentation.kind {
                    life.asks.markOpenedAsEvidence(id: presentation.id, ref: ref)
                }
            } else if fetchedLink.value?.isMissing == true {
                life.asks.clearOpenedAsk(id: presentation.id)
            } else {
                life.asks.unresolveOpenedAsk(id: presentation.id)
            }
            isUnreachable = false
            resolveError = nil
            isNotFound = false
        case .unreachable:
            isUnreachable = true
            resolveError = nil
            isNotFound = false
        case .failed(let message):
            isUnreachable = false
            resolveError = message
            isNotFound = false
        case .notFound:
            resolvedRef = nil
            life.asks.clearOpenedAsk(id: presentation.id)
            isUnreachable = false
            resolveError = nil
            isNotFound = true
        case .stalePairing:
            break
        }
    }

    /// Shows `ref`, or the newest card that replaced it, and tells the field which ask is open.
    private func open(_ ref: String) {
        let latest = life.asks.latestRef(from: ref)
        resolvedRef = latest
        life.asks.setOpenedAsk(id: presentation.id, ref: latest)
    }

    private func resignKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    // MARK: Editorial Content

    @ViewBuilder private func askBody(_ ask: ThreadAsk) -> some View {
        let decision = ask.decision
        // The card as Life has it, else as he was asked it (the read's), else as it stood when he tapped: answered, it
        // keeps its shape with its controls off.
        let card = decision ?? ask.asked ?? keptDecision
        let look = card.map(AskLook.init)
        let title = look?.title(fallback: ask.title) ?? ask.title
        let outcome = outcome(of: ask)
        let state = itemState(of: ask, outcome: outcome)
        let action = life.state(of: .answer(ref: ask.ref))
        // Answered on this screen: the card keeps its whole shape, its controls off, until it returns to the chat.
        let isAnswered = tapped != nil && tapped != AnswerPills.later && !ask.isAnswerable
        let isShown = (ask.isAnswerable || isAnswered) && !life.asks.isQueued(ask.ref)

        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            AskHeader(
                decision: card, keptDecision: keptDecision, look: look, title: title, state: state,
                line: stateBadgeLine(of: ask, look: look, outcome: outcome),
                ended: endedBlock(of: ask, outcome: outcome))

            // What and why first: a draft's reason sits under its title, then the chat, all one scroll.
            if let card, card.draft != nil,
                let why = card.context?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            {
                MarkdownView(text: why, paragraph: .threadBody, tone: Palette.fg)
            }

            if let earlierDraft, ask.isAnswerable {
                EarlierDraftRow(words: earlierDraft, face: look?.face, icon: .bubble)
            }

            if let card, card.draft != nil {
                DraftChangeSection(
                    ask: ask, decision: card, action: action, isEditingThisDraft: isEditingThisDraft,
                    isAnswered: isAnswered, tapped: $tapped, quickEdits: $quickEdits)
                if isShown {
                    askExtras(ask: ask, decision: card, look: look)
                        .disabled(isAnswered || action.isRunning)
                }
            } else if let decision, isShown {
                nonDraftLead(decision: decision, title: title)
                askExtras(ask: ask, decision: decision, look: look)
                    .disabled(isAnswered || action.isRunning)
            } else if let card {
                // Answered: what it was and what raised it, as the card showed it, its answers off.
                nonDraftLead(decision: card, title: title)
                AskLook(decision: card).body { _ in }.disabled(true)
            } else {
                if !ask.question.isEmpty, ask.question != title {
                    Text(ask.question)
                        .font(.threadBody)
                        .foregroundStyle(Palette.fg)
                        .textSelection(.enabled)
                }
                // A closed card read fresh: what raised it, as he saw it when he tapped.
                if let context = Decision.context(ask.closed?.context, beyond: [title, ask.question]) {
                    MarkdownView(text: context, paragraph: .threadBody, tone: Palette.fg)
                }
            }

            // Option A: primary Ask actions sit inline right beneath the draft / card, above the persistent AskField;
            // while he names who it is, the people to pick stand in their place.
            if life.asks.naming == ask.ref, let decision = card {
                naming(decision)
            } else {
                // Keyed by the card: going through people, the next one starts fresh (no Later menu left open).
                AskActionsSection(
                    ask: ask, decision: card, action: action, tapped: tapped, words: words,
                    isRedoing: card?.change(sent: life.asks.sentChange(ask.ref))?.state == .redoing,
                    isEditingThisDraft: isEditingThisDraft, isConfirmingUndo: $isConfirmingUndo,
                    answer: { id in answer(id, ask: ask) },
                    answerPicks: { ids in answerPicks(ids, ask: ask) },
                    later: { until in later(ask, until: until) },
                    skip: goOn,
                    undo: { undoTapped(ask) }
                )
                .id(ask.ref)
            }

            if hasRating(ask) {
                RatingRow(
                    picked: rated,
                    pick: { reaction in
                        let target = life.pairedLife
                        Task {
                            await life.answer(
                                .rating(ask.ref, RatingMark.of(reaction)), for: target, queueIfOutOfReach: true)
                            if case .succeeded = life.state(of: .answer(ref: ask.ref)) {
                                rated = reaction
                            } else if life.asks.isQueued(ask.ref) {
                                rated = reaction
                            }
                        }
                    },
                    close: { isRatingClosed = true },
                    identify: { AID.askRate(ask.ref, RatingMark.of($0).rawValue) }
                )
                .appears()
            }
        }
        .padding(.top, Metrics.Spacing.s)
        .motion(Motion.standard, value: ask.state)
        .motion(Motion.standard, value: action.isRunning)
    }

    /// Lead question and supporting context for non-draft asks (never duplicates `AskLook`'s person-picker prompt).
    @ViewBuilder private func nonDraftLead(decision: Decision, title: String) -> some View {
        let questionText = decision.question.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasPersonPicker = decision.options.contains { $0.takes == .person }
        let showsLeadQuestion =
            !questionText.isEmpty && questionText != title && decision.group != .ending && !hasPersonPicker
        if showsLeadQuestion {
            Text(questionText)
                .font(.threadBody)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }

        if let contextText = decision.contextBeyond([title, questionText]) {
            MarkdownView(text: contextText, paragraph: .threadBody, tone: Palette.fg)
        }
    }

    /// The card's own body (its plan, needs, clips, people to pick) and, for an answer that takes his words, their field.
    @ViewBuilder private func askExtras(ask: ThreadAsk, decision: Decision, look: AskLook?) -> some View {
        if let look {
            look.body { party in
                guard let request = decision.answer(naming: .person(party.ref)) else { return }
                tapped = request.options.first
                let target = life.pairedLife
                Task { await life.answer(request, for: target, queueIfOutOfReach: true) }
            }
        }

        // His words for an answer that takes a note, sent by the field's own Send.
        if let wordsOption = (look ?? AskLook(decision: decision)).answers.first(where: { $0.takes == .note }) {
            Field(
                prompt: "Your words", text: $words,
                send: { if !words.trimmingCharacters(in: .whitespaces).isEmpty { answer(wordsOption.id, ask: ask) } }
            )
            .appears(Motion.fade)
        }
    }

    // MARK: Actions & Helpers

    /// The people he may name instead of Life's guess, and Back to its answers.
    private func naming(_ decision: Decision) -> some View {
        let (suggested, others, newName) = life.asks.namingPeople(for: decision, among: life.people.value)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Button("Back") {
                tapped = nil
                Motion.animate { life.asks.naming = nil }
            }
            .buttonStyle(.pill(.quiet, size: .row))
            PersonPickList(
                suggested: suggested, others: others, newName: newName,
                pick: { party in
                    let target = life.pairedLife
                    Task {
                        await life.answerNaming(
                            decision, decision.answer(naming: .person(party.ref)), who: party.name, for: target)
                    }
                },
                create: { name in
                    let target = life.pairedLife
                    Task {
                        await life.answerNaming(decision, decision.answer(naming: .name(name)), who: name, for: target)
                    }
                }
            )
        }
        .appears(Motion.fade)
    }

    /// His tap on the answer `id`: Later, the contacts card's guess, else the option with his words when it takes them.
    private func answer(_ id: String, ask: ThreadAsk) {
        guard let decision = ask.decision ?? keptDecision else { return }
        if id == AnswerPills.later { return later(ask, until: nil) }
        if id == AskActionsSection.guess {
            guard let guess = AskLook(decision: decision).guess,
                let request = decision.answer(naming: .person(guess.ref))
            else { return }
            tapped = request.options.first
            let target = life.pairedLife
            Task { await life.answer(request, for: target, queueIfOutOfReach: true) }
            return
        }
        guard let option = decision.options.first(where: { $0.id == id }) else { return }
        // "Someone else…" opens the people to pick; the Ask Life field searches them, and its Send names who it is.
        if option.takes == .personOrName {
            tapped = option.id
            Motion.animate { life.startNaming(decision) }
            return
        }
        tapped = option.id
        let target = life.pairedLife
        Task {
            await life.answer(
                AnswerRequest(
                    ref: ask.ref,
                    options: [option.id],
                    note: option.takes == .note ? words : nil
                ),
                for: target,
                queueIfOutOfReach: true
            )
        }
    }

    /// His Done on a multi-select card: every option he ticked, in one answer.
    private func answerPicks(_ ids: [String], ask: ThreadAsk) {
        tapped = AskActionsSection.donePicks
        let target = life.pairedLife
        Task { await life.answer(AnswerRequest(ref: ask.ref, options: ids), for: target, queueIfOutOfReach: true) }
    }

    /// His Later until `until` (none: Life picks); the ask stays open on its new state with Undo, never closed under him.
    private func later(_ ask: ThreadAsk, until: Date?) {
        tapped = AnswerPills.later
        let target = life.pairedLife
        Task { await life.later(ask.ref, until: until, for: target) }
    }

    /// The next card of his walk through them, else back to where he came from.
    private func goOn() {
        if let next = walk?.next(isOpen: isOpen) {
            (walk, tapped) = (next, nil)
            Motion.animate { open(next.ref) }
        } else {
            dismiss()
        }
    }

    private func undoTapped(_ ask: ThreadAsk) {
        if ask.undoLine?.isEmpty == false, !isConfirmingUndo {
            isConfirmingUndo = true
        } else {
            isConfirmingUndo = false
            tapped = nil
            let target = life.pairedLife
            Task { await life.undo(ask.ref, for: target) }
        }
    }

    private func outcome(of ask: ThreadAsk) -> AnswerOutcome? {
        AnswerOutcome.of(
            life.state(of: .answer(ref: ask.ref)), option: keptDecision?.options.first { $0.id == tapped },
            needs: keptDecision?.needs, doneSeenBy: keptDecision?.doneSeenBy)
    }

    private func itemState(of ask: ThreadAsk, outcome: AnswerOutcome?) -> ItemState {
        switch outcome?.state {
        case .looking: return .looking
        case .settled: return .settled
        case .running: return .underWay(progress: 0, estimate: outcome?.line)
        case .waitingOnSomeone: return .waitingOnSomeone
        case nil: break
        }
        if life.asks.isQueued(ask.ref) { return .queued }
        return switch ask.state {
        case .needsYou, .unknown: .needsYou
        case .later: .later
        case .underWay: .underWay(progress: 0, estimate: nil)
        case .waitingOnSomeone: .waitingOnSomeone
        case .settled: .settled
        case .outdated: .outdated
        }
    }

    /// Only shown when the ask has an active state badge (settled, queued, later, waiting, outdated, or live outcome).
    /// Never duplicates `decision.question` under the title.
    private func stateBadgeLine(of ask: ThreadAsk, look: AskLook?, outcome: AnswerOutcome?) -> String? {
        if life.asks.isQueued(ask.ref) { return UICopy.queued }
        // A look that keeps the card open says what it saw; otherwise, after his tap, only the answer's own pill moves.
        if let outcome, outcome.state == .looking || outcome.state == .waitingOnSomeone { return outcome.line }
        if tapped != nil, tapped != AnswerPills.later { return nil }
        if let outcome { return outcome.line }
        let waitingOn = look?.face.flatMap { face in if case .party(let party) = face { party.name } else { nil } }
        return ask.standingLine(
            now: life.now(), recipient: (ask.decision ?? ask.asked)?.draft?.to ?? keptTo, waitingOn: waitingOn)
    }

    /// A step he ended, as its own block once his tap's pill is gone: what he picked, then what came of it, else when.
    private func endedBlock(of ask: ThreadAsk, outcome: AnswerOutcome?) -> ThreadAsk.Ended? {
        guard tapped == nil, outcome.map({ $0.state == .settled }) ?? true, !life.asks.isQueued(ask.ref),
            var ended = ask.ended(now: life.now(), card: ask.decision ?? ask.asked ?? keptDecision)
        else { return nil }
        ended.when = outcome?.line ?? ended.when
        return ended
    }

    private func hasRating(_ ask: ThreadAsk) -> Bool {
        guard !isRatingClosed else { return false }
        if rated != nil { return true }
        guard ask.closed?.rate != nil, ask.closed?.rate?.mark == nil else { return false }
        return life.isRatingOffered(on: ask.ref)
    }
}
