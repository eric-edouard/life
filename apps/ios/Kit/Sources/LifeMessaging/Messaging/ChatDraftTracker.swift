import Foundation
import LifeWire

/// Pure value state for tracking draft bubbles, ask slots, sweeps, and stopped revisions on a chat page.
struct ChatDraftTracker: Sendable {
    /// The `LifeThread` entry of the "Draft a reply" ask started on this page, until its draft lands, a newer message
    /// arrives or the pairing changes. Also its bubble's slot, which the draft then keeps (`slot(of:in:)`).
    private(set) var draftAskID: UUID?
    /// The bubble that ask is drawn in: its own, or the one whose suggestion he picked.
    private(set) var askSlot: String?
    /// The ask ended with no draft and nothing to pick: its bubble asks him what to write.
    private(set) var isAskEmpty = false
    /// The asks this page is done with (landed, stopped, let go), though Life may still be ending them.
    private(set) var endedAsks: Set<UUID> = []
    /// The drafts that landed after his Stop: they call for nothing (no sweep, no pill).
    private(set) var lateDrafts: Set<String> = []

    /// The bubble of each draft that landed in one already there, by its card: an ask's, or the draft it was redone from.
    private var slots: [String: String] = [:]
    /// The drafts Life was changing at the last read: the changed one comes as a new card, in the old one's bubble.
    private var changing: [String] = []
    /// The version of each draft whose words this page has shown: only another one sweeps in. Nil until its first read.
    private var written: [String: String]?
    /// He stopped the ask: a draft that lands all the same is there, never shown as new.
    private var isAskStopped = false
    /// The version of each draft whose change he stopped: its old words stand, free to send.
    private var stoppedChanges: [String: String] = [:]

    static func slot(of ask: UUID) -> String { "ask-\(ask)" }

    /// He asked for a draft: its bubble is this ask's until its draft lands. `inPlace`: he said what the last ask should
    /// be about, so its bubble goes on.
    mutating func asked(_ id: UUID?, inPlace: Bool = false) {
        let kept = inPlace ? askSlot : nil
        endAsk()
        (draftAskID, askSlot, isAskStopped) = (id, id.map { kept ?? Self.slot(of: $0) }, false)
    }

    /// Its answer brought no draft and no suggestion.
    mutating func askEndedEmpty() { isAskEmpty = draftAskID != nil }

    /// Lets go of the ask: a newer message came, or he read why it failed. `isStopped`: his Stop.
    mutating func endAsk(isStopped: Bool = false) {
        guard let ask = draftAskID else { return }
        endedAsks.insert(ask)
        (draftAskID, askSlot, isAskEmpty, isAskStopped) = (nil, nil, false, isStopped)
    }

    /// A newer message came: a draft landing from here answers it, not the ask he stopped.
    mutating func newestChanged() { isAskStopped = false }

    /// The bubble a draft is drawn in, from the frame it lands: the draft it was redone from, the ask it answers, else its
    /// own.
    func slot(of ref: String, in drafts: [ChatPage.DraftCard]) -> String {
        if let slot = slots[ref] { return slot }
        guard let draft = drafts.first(where: { $0.requestForOwner == ref }) else { return ref }
        return landingSlot(of: draft, in: drafts) ?? ref
    }

    /// The page's drafts, as each read gives them: the first read's were there before he looked; one landing in a bubble
    /// already there keeps it; one landing after his Stop counts as shown.
    mutating func reads(_ drafts: [ChatPage.DraftCard]) {
        defer {
            changing = drafts.filter { $0.revision?.state == .redoing }.map(\.requestForOwner)
        }
        guard written != nil else {
            written = Dictionary(
                drafts.map { ($0.requestForOwner, $0.cardVersion) }, uniquingKeysWith: { _, last in last })
            return
        }
        for draft in drafts where isUnseen(draft) {
            let (ref, old) = (draft.requestForOwner, changed(into: draft, in: drafts))
            if let slot = landingSlot(of: draft, in: drafts) {
                slots[ref] = slot
                if askSlot == slot { endAsk() }
            }
            let isChangeStopped = stoppedChanges.removeValue(forKey: old ?? ref) != nil
            guard isAskStopped || isChangeStopped else { continue }
            if !isChangeStopped { isAskStopped = false }
            written?[ref] = draft.cardVersion
            lateDrafts.insert(ref)
        }
    }

    /// Whether Life wrote this version since the page was read: its words are still to come in. Never his own, nor one
    /// he stopped.
    func isNew(_ draft: ChatPage.DraftCard) -> Bool {
        guard isUnseen(draft), draft.handEditedAt == nil, !isAskStopped else { return false }
        if stoppedChanges[draft.requestForOwner] != nil { return false }
        return written?[draft.requestForOwner] != nil || !changing.contains { stoppedChanges[$0] != nil }
    }

    /// Takes the one sweep of this version: true the first time it is drawn, never on a reopen or a scroll back.
    mutating func takesSweep(_ draft: ChatPage.DraftCard, in drafts: [ChatPage.DraftCard]) -> Bool {
        guard isNew(draft) else { return false }
        if let slot = landingSlot(of: draft, in: drafts) {
            slots[draft.requestForOwner] = slot
            if askSlot == slot { endAsk() }
        }
        written?[draft.requestForOwner] = draft.cardVersion
        return true
    }

    /// Stop while Life changes a draft: what it was stands. The change itself may still land.
    mutating func stopChange(of ref: String, cardVersion: String) {
        stoppedChanges[ref] = cardVersion
    }

    mutating func clearStoppedChange(of ref: String) {
        stoppedChanges[ref] = nil
    }

    func isChangeStopped(of ref: String, cardVersion: String) -> Bool {
        stoppedChanges[ref] == cardVersion
    }

    private func isUnseen(_ draft: ChatPage.DraftCard) -> Bool {
        written.map { $0[draft.requestForOwner] != draft.cardVersion } ?? false
    }

    private func landingSlot(of draft: ChatPage.DraftCard, in drafts: [ChatPage.DraftCard]) -> String? {
        if let old = changed(into: draft, in: drafts) { return slots[old] ?? old }
        guard let askSlot else { return nil }
        let landing = drafts.first { isNew($0) && changed(into: $0, in: drafts) == nil }
        return landing?.requestForOwner == draft.requestForOwner ? askSlot : nil
    }

    /// The draft that left as this one, never seen before, came: Life's change withdraws the card and asks a new one.
    private func changed(into draft: ChatPage.DraftCard, in drafts: [ChatPage.DraftCard]) -> String? {
        guard let written, written[draft.requestForOwner] == nil else { return nil }
        return changing.first { old in !drafts.contains { $0.requestForOwner == old } }
    }
}
