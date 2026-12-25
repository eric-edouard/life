@testable import LifeActions
@testable import LifeMessaging
@testable import LifeWire
import Foundation
import Testing

// One draft from the sparkle to its message (plan 2026-12-23-chat-redesign, D1-D6): what he tapped on it (`DraftTaps`)
// and the bubble it is drawn in (`ChatSends`). Made-up people only.

private let v1 = "0000000000000001"
private let v2 = "0000000000000002"

private func draft(
    _ ref: String = "dec_a", _ cardVersion: String = v1, revision: RequestForOwner.Revision? = nil,
    handEditedAt: String? = nil
) -> ChatPage.DraftCard {
    ChatPage.DraftCard(
        requestForOwner: ref, cardVersion: cardVersion,
        draft: RequestForOwner.Draft(to: "Ben", channel: "whatsapp", words: ["See you at 8"]), options: [],
        handEditedAt: handEditedAt, revision: revision, isRevisable: true)
}

private let redoing = RequestForOwner.Revision(at: "2026-12-23T10:00:00Z", words: "Shorter", state: .redoing)

@MainActor private func sends(
    _ taps: DraftTaps = DraftTaps(),
    end: @escaping @MainActor (ChatAnswer) -> ChatAnswerEnd = { _ in .outOfReach }
) -> ChatSends {
    ChatSends(now: { Date(timeIntervalSince1970: 0) }, newest: { _ in nil }, taps: taps) { answer, _, _ in end(answer) }
}

/// Undo's time, ended by hand, and how many times Life heard the discard.
@MainActor private final class Undo {
    var commits = 0
    private var waiting: CheckedContinuation<Void, Never>?
    func wait() async { await withCheckedContinuation { waiting = $0 } }
    func ends() async {
        while waiting == nil { await Task.yield() }
        waiting?.resume()
        waiting = nil
    }
}

// MARK: Discard

@Test @MainActor func aDiscardHidesThatVersionAtOnceAndGoesOnlyAfterItsUndo() async {
    let (taps, undo) = (DraftTaps(), Undo())
    let discard = Task {
        await taps.discard("dec_a", cardVersion: v1, undoTime: { await undo.wait() }) {
            undo.commits += 1
            return nil
        }
    }
    while !taps.isDiscarded("dec_a", cardVersion: v1) { await Task.yield() }
    #expect(undo.commits == 0)
    // A read under way still has it: hidden. A newer version is another draft: shown.
    #expect(!taps.isDiscarded("dec_a", cardVersion: v2))
    await undo.ends()
    await discard.value
    #expect(undo.commits == 1 && taps.isDiscarded("dec_a", cardVersion: v1))
}

@Test @MainActor func undoSendsNothingAndBringsTheDraftBack() async {
    let (taps, undo) = (DraftTaps(), Undo())
    let discard = Task {
        await taps.discard("dec_a", cardVersion: v1, undoTime: { await undo.wait() }) {
            undo.commits += 1
            return nil
        }
    }
    while !taps.isDiscarded("dec_a", cardVersion: v1) { await Task.yield() }
    taps.undoDiscard(of: "dec_a")
    #expect(!taps.isDiscarded("dec_a", cardVersion: v1))
    await undo.ends()
    await discard.value
    #expect(undo.commits == 0)
}

@Test @MainActor func lifesRefusalBringsTheDraftBackWithWhy() async {
    let taps = DraftTaps()
    await taps.discard("dec_a", cardVersion: v1, undoTime: { /* over at once */  }) { "It was edited since." }
    #expect(!taps.isDiscarded("dec_a", cardVersion: v1))
    #expect(taps.refusal(of: "dec_a", cardVersion: v1) == "It was edited since.")
    #expect(taps.refusal(of: "dec_a", cardVersion: v2) == nil)
}

/// Asking for another draft ends the Undo: Life hears the discard once, before the new ask.
@Test @MainActor func askingAgainEndsTheUndoAndDiscardsOnce() async {
    let (taps, undo) = (DraftTaps(), Undo())
    let discard = Task {
        await taps.discard("dec_a", cardVersion: v1, undoTime: { await undo.wait() }) {
            undo.commits += 1
            return nil
        }
    }
    while !taps.isDiscarded("dec_a", cardVersion: v1) { await Task.yield() }
    await taps.endUndo(of: "dec_a")
    #expect(undo.commits == 1)
    taps.undoDiscard(of: "dec_a")
    #expect(taps.isDiscarded("dec_a", cardVersion: v1))
    await undo.ends()
    await discard.value
    #expect(undo.commits == 1)
}

/// An Undo on the settled card, long after the toast's: the same version is open again, with its answers.
@Test @MainActor func undoingARecordedAnswerBringsTheDraftBackEverywhere() async {
    let taps = DraftTaps()
    await taps.discard("dec_a", cardVersion: v1, undoTime: { /* over at once */  }) { nil }
    #expect(taps.isDiscarded("dec_a", cardVersion: v1))
    taps.answerUndone("dec_a")
    #expect(!taps.isDiscarded("dec_a", cardVersion: v1))
    taps.tap(OwnerRequestNotification.later, on: "dec_a", cardVersion: v1)
    taps.answerUndone("dec_a")
    #expect(taps.tapped("dec_a", cardVersion: v1) == nil)
}

/// His Stop of a change names it as such: never an Undo, which could take back a send, and never kept for later.
@Test func stoppingAChangeIsItsOwnAnswer() {
    let stop = AnswerRequest.stoppingRevision("dec_a")
    #expect(stop.stopRevise == true && !stop.isUndo && stop.changesDraft && stop.leavesOpen)
}

// MARK: Sends

/// Out of reach nothing went, so nothing is left busy; one that may have gone stays his, never offered again.
@Test @MainActor func aSendOutOfReachLeavesNothingBusyAndOneThatMayHaveGoneStays() async {
    let taps = DraftTaps()
    let send = AnswerRequest(ref: "dec_a", options: ["send"], cardVersion: v1)
    let unreached = sends(taps)
    #expect(await unreached.answerDraft(.card(send), ref: "dec_a", shown: draft()) == .outOfReach)
    #expect(unreached.activeDrafts.isEmpty && taps.tapped("dec_a", cardVersion: v1) == nil)

    let unsure: ActionState<ActionProof> = .failed(
        ActionFailure(reason: "Dropped", retry: .no, mayHaveHappened: true), steps: [])
    let maybe = sends(taps) { _ in .answered(ref: "dec_a", unsure) }
    _ = await maybe.answerDraft(.card(send), ref: "dec_a", shown: draft())
    #expect(maybe.activeDraft("dec_a") != nil && taps.tapped("dec_a", cardVersion: v1) == "send")
    #expect(
        DraftBarState.of(
            action: unsure, tapped: taps.tapped("dec_a", cardVersion: v1), send: "send", isRedrafting: false
        )
        .controls == [.check])
    // Edited since, it is another draft.
    #expect(taps.tapped("dec_a", cardVersion: v2) == nil)
}

// MARK: One bubble

@Test @MainActor func aDraftLandsInItsAsksBubbleAndKeepsIt() {
    let (page, ask) = (sends(), UUID())
    page.reads([])
    page.asked(ask)
    let landed = [draft()]
    // From the frame it lands, before the read is noted, and ever after.
    #expect(page.slot(of: "dec_a", in: landed) == ChatSends.slot(of: ask))
    page.reads(landed)
    #expect(page.slot(of: "dec_a", in: landed) == ChatSends.slot(of: ask) && page.draftAskID == nil)
    #expect(page.slot(of: "dec_a", in: []) == ChatSends.slot(of: ask))
}

/// Nothing obvious to write: what he picks is a new ask, written in the bubble that suggested it.
@Test @MainActor func aPickedSuggestionIsWrittenInTheBubbleThatHeldIt() {
    let (page, first, picked) = (sends(), UUID(), UUID())
    page.reads([])
    page.askEndedEmpty()
    #expect(!page.isAskEmpty)
    page.asked(first)
    page.askEndedEmpty()
    #expect(page.isAskEmpty)
    page.asked(picked, inPlace: true)
    #expect(page.draftAskID == picked && page.endedAsks == [first] && !page.isAskEmpty)
    let landed = [draft()]
    #expect(page.slot(of: "dec_a", in: landed) == ChatSends.slot(of: first))
    page.reads(landed)
    #expect(page.draftAskID == nil && page.askSlot == nil)
    // Asked afresh, the next has a bubble of its own.
    let next = UUID()
    page.asked(next)
    #expect(page.askSlot == ChatSends.slot(of: next))
    // Nothing was asked: no bubble waits for a draft.
    page.asked(nil, inPlace: true)
    #expect(page.askSlot == nil && page.draftAskID == nil)
}

@Test @MainActor func wordsSweepOncePerVersionAndNeverOnAReopen() {
    let page = sends()
    // There when the page was first read: never swept.
    page.reads([draft()])
    #expect(!page.takesSweep(draft(), in: [draft()]))
    let changed = [draft("dec_a", v2)]
    page.reads(changed)
    #expect(page.isNew(changed[0]))
    #expect(page.takesSweep(changed[0], in: changed))
    // Drawn again (scrolled back, reopened): still.
    #expect(!page.takesSweep(changed[0], in: changed) && !page.isNew(changed[0]))
    // His own edit is his: it never sweeps.
    let edited = draft("dec_a", "0000000000000003", handEditedAt: "2026-12-23T10:00:00Z")
    #expect(!page.takesSweep(edited, in: [edited]))
}

/// Life's change withdraws the card and asks a new one: the new words come in the old bubble.
@Test @MainActor func aChangedDraftKeepsItsBubbleThoughItsCardIsNew() {
    let page = sends()
    page.reads([draft("dec_a", v1, revision: redoing)])
    let changed = [draft("dec_b", v2)]
    #expect(page.slot(of: "dec_b", in: changed) == "dec_a")
    page.reads(changed)
    #expect(page.takesSweep(changed[0], in: changed))
    #expect(page.slot(of: "dec_b", in: changed) == "dec_a")
    // Another draft beside one still being changed has its own.
    let other = sends()
    other.reads([draft("dec_a", v1, revision: redoing)])
    #expect(other.slot(of: "dec_c", in: [draft("dec_a", v1, revision: redoing), draft("dec_c")]) == "dec_c")
}

// MARK: Stop

@Test @MainActor func aDraftLandingAfterStopIsNotShownAsNew() {
    let (page, ask) = (sends(), UUID())
    page.reads([])
    page.asked(ask)
    page.endAsk(isStopped: true)
    #expect(page.endedAsks == [ask])
    let late = [draft()]
    #expect(!page.isNew(late[0]))
    page.reads(late)
    #expect(page.lateDrafts == ["dec_a"] && !page.takesSweep(late[0], in: late))
    // Asked again, the next one is new.
    page.asked(UUID())
    let next = [late[0], draft("dec_b")]
    #expect(page.isNew(next[1]))
}

@Test @MainActor func stoppingAChangeKeepsTheOldWordsAndItsLateResultIsNotNew() {
    let page = sends()
    page.reads([draft("dec_a", v1, revision: redoing)])
    page.stopChange(of: "dec_a", cardVersion: v1)
    #expect(page.isChangeStopped(of: "dec_a", cardVersion: v1))
    let late = [draft("dec_b", v2)]
    #expect(!page.isNew(late[0]))
    page.reads(late)
    #expect(page.lateDrafts == ["dec_b"] && !page.takesSweep(late[0], in: late))
}
