import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

@MainActor @Observable final class CardFullScreenState {
    let zoomScope = UUID()
    let mediaZoomScope = UUID()
    var isConfirmingUndo = false
    /// The option his tap answered (`AnswerPills.later` for Later): its pill spins, then settles.
    var tapped: String?
    var rated: Reaction?
    var isRatingClosed = false
    var keptRequest: RequestForOwner?
    var keptTo: String?
    /// In-progress multi-select ticks and sign-in selection; kept above `PageShell` across Duo rotation.
    var inProgress = AskInProgressState()
    /// Going through guessed people: where he is in the list he opened.
    var walk: CardWalk?
    /// `cards.readConfirmedAt` when the owner tapped a `show-on-computer` option: clears on the first refresh so a
    /// cleared wire handoff is never resurrected by a stale local answer result.
    var handoffTapConfirmedAt: Date?
    var failedReviewFileIDs: Set<String> = []
    var reviewReloadAttempt = 0
}

extension CardFullScreenView {
    // MARK: Actions & Helpers

    /// The people he may name instead of Life's guess, and Back to its answers.
    func naming(_ requestForOwner: RequestForOwner, state: CardFullScreenState) -> some View {
        let (suggested, others, newName) = cards.namingPeople(for: requestForOwner, among: people.value)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Button(GlanceCopy.back) {
                state.tapped = nil
                Motion.animate { cards.naming = nil }
            }
            .buttonStyle(.pill(.quiet, size: .row))
            PersonPickList(
                suggested: suggested, others: others, newName: newName,
                pick: { party in
                    let target = life.pairedLife
                    Task {
                        await life.answerNaming(
                            requestForOwner, requestForOwner.answer(naming: .person(party.ref)), who: party.name,
                            for: target)
                    }
                },
                create: { name in
                    let target = life.pairedLife
                    Task {
                        await life.answerNaming(
                            requestForOwner, requestForOwner.answer(naming: .name(name)), who: name, for: target)
                    }
                }
            )
        }
        .appears(Motion.fade)
    }

    /// His tap on the answer `id`: Later, the contacts card's guess, else the option with his words when it takes them.
    func answer(_ id: String, ask: RequestThreadItem, state: CardFullScreenState) {
        guard let ownerRequest = ask.requestForOwner ?? state.keptRequest else { return }
        if id == AnswerPills.later { later(ask, state: state); return }
        if id == AppPillID.guess {
            guard let guess = AskLook(requestForOwner: ownerRequest).guess,
                let request = ownerRequest.answer(naming: .person(guess.ref))
            else { return }
            tap(request, on: ownerRequest, state: state)
            return
        }
        guard ownerRequest.unavailableProofReason(forOption: id, failedFileIDs: state.failedReviewFileIDs) == nil else {
            return
        }
        guard let option = ownerRequest.options.first(where: { $0.id == id }), option.pays != true else { return }
        // "Someone else…" opens the people to pick; the Ask Life field searches them, and its Send names who it is.
        if option.takes == .personOrName {
            state.tapped = option.id
            Motion.animate { life.startNaming(ownerRequest) }
            return
        }
        let isLater = option.role == .later || option.role == .putOff
        if option.role == .showOnComputer {
            state.handoffTapConfirmedAt = cards.readConfirmedAt ?? .distantPast
        }
        tap(
            AnswerRequest(
                ref: ask.ref, options: [option.id], note: nil,
                cardVersion: isLater ? nil : ownerRequest.cardVersion),
            on: ownerRequest, state: state)
    }

    /// His tap, through the one in-app gate (`LifeStore.answerTapped`): clears any earlier ended state (such as Undo)
    /// so only this tap's own success counts, shows its pill at once, and goes back to unpicked when the chat's draft
    /// can't go out of reach.
    func tap(
        _ request: AnswerRequest, on requestForOwner: RequestForOwner?,
        showing pill: String? = nil, state: CardFullScreenState
    ) {
        let pill = pill ?? request.options.first
        life.forget(.answer(ref: request.ref))
        state.tapped = pill
        let target = life.pairedLife
        Task {
            if await !life.answerTapped(request, on: requestForOwner, for: target), state.tapped == pill {
                state.tapped = nil
            }
        }
    }

    /// His Done on a multi-select card: every option he ticked, in one answer.
    func answerPicks(_ ids: [String], ask: RequestThreadItem, state: CardFullScreenState) {
        let ownerRequest = ask.requestForOwner ?? state.keptRequest
        tap(
            AnswerRequest(ref: ask.ref, options: ids, cardVersion: ownerRequest?.cardVersion), on: ownerRequest,
            showing: AppPillID.donePicks, state: state)
    }

    /// One-tap Later with no `until` (Life returns at the card's `askAgainAt`); the ask stays open with Undo.
    func later(_ ask: RequestThreadItem, state: CardFullScreenState) {
        life.forget(.answer(ref: ask.ref))
        state.tapped = AnswerPills.later
        let target = life.pairedLife
        Task { await life.later(ask.ref, for: target) }
    }

    /// The next card of his walk through them, else back to where he came from.
    func goOn(state: CardFullScreenState) {
        if let next = state.walk?.next(isOpen: isOpen) {
            (state.walk, state.tapped) = (next, nil)
            Motion.animate { open(next.ref) }
        } else {
            dismiss()
        }
    }

    func cancelQueued(_ ask: RequestThreadItem, state: CardFullScreenState) {
        state.tapped = nil
        Motion.animate { life.cancelQueued(ask.ref) }
    }

    func itemState(of ask: RequestThreadItem, outcome: AnswerOutcome?) -> ItemState {
        switch outcome?.state {
        case .looking: return .looking
        case .settled: return .settled
        case .waitingOnSomeone: return .waitingOnSomeone
        case .later: return .later
        case nil: break
        }
        if cards.isQueued(ask.ref) { return .queued }
        return switch ask.state {
        case .needsYou, .unknown: .needsYou
        case .later, .scheduled: .later
        case .underWay: .underWay(progress: 0, estimate: nil)
        case .waitingOnSomeone: .waitingOnSomeone
        case .settled: .settled
        case .outdated: .outdated
        }
    }

    /// Only shown when the ask has an active state badge (settled, later, waiting, outdated, or live outcome).
    /// Queued answers show their full "Waiting for your computer…" bar with Cancel in `AskActionsSection` instead.
    /// Never duplicates `request.question` under the title.
    func stateBadgeLine(
        of ask: RequestThreadItem, look: AskLook?, outcome: AnswerOutcome?, state: CardFullScreenState
    ) -> String? {
        if cards.isQueued(ask.ref) { return nil }
        let card = ask.requestForOwner ?? ask.asked ?? state.keptRequest
        if isRequestingHandoff(for: ask, card: card) || activeHandoff(for: ask, card: card) != nil { return nil }
        // A look that keeps the card open says what it saw; Later / Not yet show the server's chosen return time.
        if let outcome,
            outcome.state == .looking || outcome.state == .waitingOnSomeone || outcome.state == .later
        {
            return outcome.line
        }
        if state.tapped != nil, state.tapped != AnswerPills.later { return nil }
        if let outcome { return outcome.line }
        let waitingOn = look?.face.flatMap { face in if case .party(let party) = face { party.name } else { nil } }
        return ask.standingLine(
            now: life.now(), recipient: (ask.requestForOwner ?? ask.asked)?.draft?.to ?? state.keptTo,
            waitingOn: waitingOn)
    }

    /// A step he ended, as its own block once his tap's pill is gone: what he picked, then what came of it, else when.
    func endedBlock(
        of ask: RequestThreadItem, outcome: AnswerOutcome?, state: CardFullScreenState
    ) -> RequestThreadItem.Ended? {
        guard state.tapped == nil, outcome.map({ $0.state == .settled }) ?? true, !cards.isQueued(ask.ref),
            var ended = ask.ended(now: life.now(), card: ask.requestForOwner ?? ask.asked ?? state.keptRequest)
        else { return nil }
        ended.when = outcome?.line ?? ended.when
        return ended
    }

    func hasRating(_ ask: RequestThreadItem, state: CardFullScreenState) -> Bool {
        // Right after his answer the page only confirms it, then goes back: the rating waits for the settled ask's page.
        guard !state.isRatingClosed, state.tapped == nil else { return false }
        if state.rated != nil { return true }
        // Life offers it on one card a day, in its zone (`rateOffersOf`).
        return ask.closed?.rate != nil && ask.closed?.rate?.mark == nil
    }

    /// True only when `ask` is an open, unqueued, unsent, undiscarded outgoing send draft waiting on the owner.
    func hasWaitingOutgoingDraft(for ask: RequestThreadItem, state: CardFullScreenState) -> Bool {
        guard let ownerRequest = ask.requestForOwner else { return false }
        let action = life.cardActionState(for: ask.ref, version: ask.requestForOwner?.cardVersion)
        let isSendingInChat =
            ownerRequest.chatPage.map { messaging.sends($0).activeDraft(ownerRequest.ref) != nil } ?? false
        let isDiscarded = life.isDraftDiscarded(
            ownerRequest.ref, cardVersion: ownerRequest.cardVersion, options: ownerRequest.options)
        let hasOutgoingOption =
            DraftAnswers(
                options: ownerRequest.options, askAgainAt: ownerRequest.askAgainAt, isDebt: ownerRequest.isPayment
            ).send != nil
        return PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: ownerRequest.draft != nil,
            hasOutgoingOption: hasOutgoingOption,
            isAnswerable: ask.isAnswerable,
            isClosed: ask.closed != nil,
            isSent: ask.closed?.sent != nil || action.isConfirmed(isSend: true),
            isQueued: cards.isQueued(ask.ref),
            isDiscarded: isDiscarded,
            isAnswering: state.tapped != nil || action.isRunning || isSendingInChat,
            isEditing: isEditingThisDraft
        )
    }

    func resolveCard() { Task { await resolveIfNeeded() } }

}
