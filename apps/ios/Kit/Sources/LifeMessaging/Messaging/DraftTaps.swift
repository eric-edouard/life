import Foundation
import LifeWire
import Observation

/// What he last tapped on each of Life's drafts, by its card, the same on every page that shows it (its chat, a person's
/// page, its own page, its matter): a Discard hides that version at once and goes to Life only once its Undo passed, so
/// an Undo never has to reverse anything; any other answer is remembered, so where it stands shows wherever he looks and a
/// Send that may have gone is never offered twice.
@preconcurrency
@MainActor @Observable
public final class DraftTaps {
    public static let shared = DraftTaps()
    /// How long Undo is offered.
    nonisolated public static let undoSeconds: Double = 5

    /// Life did not take his Discard of `cardVersion`: the draft is back, with why.
    public struct Refusal: Equatable, Sendable {
        public let cardVersion: String
        public let why: String
    }

    private struct Waiting {
        let id = UUID()
        /// Gives Life the discard, or keeps it while out of reach; why it did not take it, nil once it is on its way.
        let commit: @MainActor () async -> String?
    }

    private var discarded: [String: String] = [:]
    private var waiting: [String: Waiting] = [:]
    private var refusals: [String: Refusal] = [:]
    private var answers: [String: (cardVersion: String?, option: String)] = [:]

    public init() { /* nothing tapped yet */  }

    // MARK: Discard

    /// Marks `cardVersion` as discarded synchronously before the undo timer task begins so focus and transition
    /// observers see the discard on the same frame.
    public func markDiscarding(_ ref: String, cardVersion: String) {
        (discarded[ref], refusals[ref]) = (cardVersion, nil)
    }

    /// Hides `cardVersion` of the card `ref` now and commits it once `undoTime` ends, unless he undid it meanwhile.
    @preconcurrency
    public func discard(
        _ ref: String, cardVersion: String, undoTime: @MainActor () async -> Void,
        commit: @escaping @MainActor () async -> String?
    ) async {
        let one = Waiting(commit: commit)
        (discarded[ref], waiting[ref], refusals[ref]) = (cardVersion, one, nil)
        await undoTime()
        guard waiting[ref]?.id == one.id else { return }
        waiting[ref] = nil
        if let why = await one.commit() { refused(ref, cardVersion: cardVersion, why: why) }
    }

    /// His Undo, while nothing was sent yet: the draft is as it was.
    public func undoDiscard(of ref: String) {
        guard waiting.removeValue(forKey: ref) != nil else { return }
        discarded[ref] = nil
    }

    /// Life took back his answer (the Undo of a settled card): the same version is open again, on every page.
    public func answerUndone(_ ref: String) { (discarded[ref], answers[ref], refusals[ref]) = (nil, nil, nil) }

    /// His Undo ends now (he asks for another draft): the discard goes to Life without waiting.
    public func endUndo(of ref: String) async {
        guard let one = waiting.removeValue(forKey: ref), let cardVersion = discarded[ref] else { return }
        if let why = await one.commit() { refused(ref, cardVersion: cardVersion, why: why) }
    }

    /// Whether he discarded this version: a page read under way never brings it back; a newer one shows.
    public func isDiscarded(_ ref: String, cardVersion: String) -> Bool { discarded[ref] == cardVersion }

    /// Life did not take the discard: the draft comes back, with `why` in one line.
    public func refused(_ ref: String, cardVersion: String, why: String) {
        if discarded[ref] == cardVersion { discarded[ref] = nil }
        refusals[ref] = Refusal(cardVersion: cardVersion, why: why)
    }

    /// Why this version is still here though he discarded it.
    public func refusal(of ref: String, cardVersion: String) -> String? {
        refusals[ref].flatMap { $0.cardVersion == cardVersion ? $0.why : nil }
    }

    // MARK: Every other answer

    /// He tapped `option` on this version of the card (Later as `OwnerRequestNotification.later`).
    public func tap(_ option: String, on ref: String, cardVersion: String?) {
        answers[ref] = (cardVersion, option)
        refusals[ref] = nil
    }

    /// The option he last tapped on this version, while its answer says where the card stands.
    public func tapped(_ ref: String, cardVersion: String) -> String? {
        answers[ref].flatMap { $0.cardVersion == cardVersion ? $0.option : nil }
    }

    /// His tap says nothing any more: it never left, or he is changing the draft.
    public func forget(_ ref: String) { answers[ref] = nil }
}

extension MessagingStore {
    /// The page's drafts read again after an answer that went another way than its Sends (a discard, a queued answer).
    public func rereadDrafts(in target: ChatPageTarget) async {
        await page(target).refreshDraftState()
        await list.refresh(isAfterChange: true)
    }
}

extension ChatPageStore {
    /// Whether a message of his sent now through `source` joins the last one drawn: the same run, so no new-run gap.
    public func continuesHisRun(through source: String?, now: Date) -> Bool {
        guard let last = shown.last?.message else { return false }
        return last.fromMe && last.chat.source == source && now.timeIntervalSince(last.at) <= Self.runGap
    }
}
