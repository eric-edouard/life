import Foundation
import LifeReadState
import LifeWire

extension ThreadRequests {
    /// One draft edit as it is open.
    public struct OpenDraftEdit: Equatable, Sendable {
        public fileprivate(set) var edit: DraftEdit
        /// Where it is open: a chat page's field, or nil for Life's.
        public fileprivate(set) var chat: ChatPageTarget?
        /// Moves between fields preserve this ID. Reopening changes it to fence out stale submissions.
        public let session: UUID
        /// Every message of the draft as he has it; the field holds `edit.bubble`'s. Kept until he leaves or it is saved.
        public fileprivate(set) var bubbles: [ComposerBubble]
        /// What he writes goes in the chat's language.
        public fileprivate(set) var isTranslated = false
        fileprivate var submission: DraftEditSubmission {
            DraftEditSubmission(session: session, edit: edit, bubbles: bubbles, isTranslated: isTranslated)
        }
        fileprivate var active: Int? { bubbles.indices.contains(edit.bubble) ? edit.bubble : nil }

        /// Message `i` as Life drafted it.
        fileprivate mutating func restore(_ i: Int) {
            guard case .byHand(let original) = edit.kind, original.indices.contains(i) else { return }
            bubbles[i] = ComposerBubble(drafted: original[i])
        }

        /// Leaving the message in the field: one he had emptied is as it was.
        fileprivate mutating func restoreEmptied() {
            guard let active, bubbles[active].words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return
            }
            restore(active)
        }

        /// The messages he changed in `mine`, over the ones here, but for those in `newer`. One the draft no longer has
        /// joins its last.
        fileprivate mutating func takeBack(_ mine: DraftEditSubmission, except newer: [Int] = []) {
            let mine = chat == nil ? mine.untranslated : mine
            for i in mine.changed where !newer.contains(i) {
                if bubbles.indices.contains(i) {
                    bubbles[i] = mine.bubbles[i]
                } else if let last = bubbles.indices.last {
                    bubbles[last].words += "\n" + mine.bubbles[i].words
                }
            }
            if !mine.changed.isEmpty { isTranslated = mine.isTranslated }
        }

        /// The draft reads otherwise now: his changes stand over its new words.
        fileprivate mutating func follow(_ words: [String], cardVersion: String) {
            edit.cardVersion = cardVersion
            guard edit.isByHand, edit.kind != .byHand(original: words) else { return }
            let mine = submission
            edit.kind = .byHand(original: words)
            edit.bubble = max(0, min(edit.bubble, words.count - 1))
            bubbles = words.map { ComposerBubble(drafted: $0) }
            takeBack(mine)
        }
    }

    /// A hand edit Life was given: what the draft shows until a read brings the version it made.
    struct SavedEdit {
        let submission: DraftEditSubmission
        let chat: ChatPageTarget?
        let words: [ComposerBubble.Outgoing]
        /// The version it made, once Life says it.
        var made: String?
        var isTaken = false
        /// A page shows another version than the one he edited.
        var isReplaced = false
    }

    /// The draft edit open in a field (`chat`, nil for Life's).
    public func draftEdit(in chat: ChatPageTarget? = nil) -> DraftEdit? { openDraftEdit(in: chat)?.edit }

    public func composerRef(onMatter requests: [RequestForOwner]) -> String? {
        if let edit = draftEdit(), edit.isAnsweringCard {
            guard requests.contains(where: { latestRef(from: $0.ref) == edit.ref }),
                let live = askOnAMatter(edit.ref)?.requestForOwner, live.cardVersion == edit.cardVersion
            else { return nil }
            return edit.ref
        }
        return requests.first { $0.draft != nil && ($0.reviewFiles ?? []).isEmpty }?.ref
    }

    public func activeCardAnswer(_ ref: String) -> DraftEdit? {
        guard let open = draftEdits[ref], open.chat == nil, open.edit.isAnsweringCard else { return nil }
        return open.edit
    }

    /// Whether he is editing card `ref` in the field this place shows (`chat`, nil for Life's): an edit left open in
    /// another field is not this one's, so it never holds this place's Send.
    public func isEditingDraft(_ ref: String, in chat: ChatPageTarget? = nil) -> Bool {
        draftEdit(in: chat)?.ref == ref
    }

    /// The field's words while a draft edit is open there: the message he edits, or what to change; empty when none is.
    public func draftEditWords(in chat: ChatPageTarget? = nil) -> String {
        openDraftEdit(in: chat).flatMap { open in open.active.map { open.bubbles[$0].words } } ?? ""
    }

    /// He typed in the field while a draft edit is open there.
    public func setDraftEditWords(_ words: String, in chat: ChatPageTarget? = nil) {
        guard let open = openDraftEdit(in: chat), let i = open.active else { return }
        draftEdits[open.edit.ref]?.bubbles[i].words = words
    }

    /// Every message of the draft he edits in a field, for its translation.
    public func draftEditBubbles(in chat: ChatPageTarget? = nil) -> [ComposerBubble] {
        openDraftEdit(in: chat)?.bubbles ?? []
    }
    public func setDraftEditBubble(_ i: Int, _ bubble: ComposerBubble, in chat: ChatPageTarget? = nil) {
        guard let open = openDraftEdit(in: chat), open.bubbles.indices.contains(i) else { return }
        draftEdits[open.edit.ref]?.bubbles[i] = bubble
    }
    public func setDraftEditTranslated(_ isTranslated: Bool, in chat: ChatPageTarget? = nil) {
        guard let open = openDraftEdit(in: chat), open.isTranslated != isTranslated else { return }
        draftEdits[open.edit.ref]?.isTranslated = isTranslated
    }

    /// Another message of the draft he edits comes into the field; what he wrote in the last one stays, unless he had
    /// emptied it: that one is as it was.
    public func editDraftBubble(_ i: Int, in chat: ChatPageTarget? = nil) {
        guard var open = openDraftEdit(in: chat), open.edit.isByHand, open.bubbles.indices.contains(i) else { return }
        if open.active != i { open.restoreEmptied() }
        open.edit.bubble = i
        draftEdits[open.edit.ref] = open
    }

    /// ✕ over the field: the message there is as it was. The edit ends unless he changed others: those are for the caller
    /// to save.
    public func undoDraftBubble(in chat: ChatPageTarget? = nil) {
        guard var open = openDraftEdit(in: chat) else { return }
        open.restore(open.edit.bubble)
        if open.submission.changed.isEmpty {
            cancelDraftEdit(in: chat)
        } else {
            draftEdits[open.edit.ref] = open
        }
    }

    /// The words the draft `ref` shows in place of the ones read: his edit open in this place's field, as he types, then
    /// the one on its way to Life until its version is read. Nil: as read.
    public func editedWords(of ref: String, cardVersion: String?, in chat: ChatPageTarget? = nil)
        -> [ComposerBubble.Outgoing]?
    {
        if let open = draftEdits[ref], open.chat == chat, open.edit.isByHand {
            return open.bubbles.map { $0.shown(isTranslated: open.isTranslated) }
        }
        return isSavingEdit(of: ref, cardVersion: cardVersion) ? savedEdits[ref]?.words : nil
    }

    /// His edit of the draft at this version is on its way: its Send waits for the version it makes.
    public func isSavingEdit(of ref: String, cardVersion: String?) -> Bool {
        savedEdits[ref].map { $0.submission.edit.cardVersion == cardVersion } ?? false
    }

    /// A page shows the draft `ref` at `cardVersion`, reading `words`: an edit saved over an older version stands in for
    /// it no more. The edit open in a field goes on over these words, so Done names a version Life takes.
    public func draftShown(_ ref: String, words: [String], cardVersion: String) {
        guard !isSavingEdit(of: ref, cardVersion: cardVersion) else { return }
        savedEdits[ref]?.isReplaced = true
        dropReplaced(ref)
        guard !words.isEmpty, var open = draftEdits[ref], open.edit.cardVersion != cardVersion else { return }
        if open.edit.isAnsweringCard {
            setAsideDraftEdit(ref)
            return
        }
        open.follow(words, cardVersion: cardVersion)
        draftEdits[ref] = open
    }

    /// A card's version changed or it is no longer answerable: an open card-answer bar closes and sets its words aside.
    /// `hasCalendar`: its event has one now. Any other change while he was choosing keeps his words with the old version.
    public func cardVersionChanged(_ ref: String, cardVersion: String?, hasCalendar: Bool = false) {
        if let open = draftEdits[ref], open.edit.isAnsweringCard,
            cardVersion == nil || open.edit.cardVersion != cardVersion
        {
            setAsideDraftEdit(ref)
        }
        guard let cardVersion else { return }
        if calendarMoves[ref]?.to != cardVersion { calendarMoves[ref] = nil }
        guard let left = calendarSteps[ref], left != cardVersion else { return }
        calendarSteps[ref] = nil
        guard hasCalendar else { return }
        calendarMoves[ref] = (left, cardVersion)
        for (key, words) in heldAnswers {
            let now = currentAnswerKey(key)
            guard now != key else { continue }
            heldAnswers[key] = nil
            heldAnswers[now] = words
        }
    }

    /// Where words said for the answer `key` go now.
    private func currentAnswerKey(_ key: String) -> String {
        for (ref, move) in calendarMoves {
            let old = ":\(move.from.utf8.count):\(move.from)"
            guard key.hasPrefix("\(ref):answer:"), key.hasSuffix(old) else { continue }
            return String(key.dropLast(old.count)) + ":\(move.to.utf8.count):\(move.to)"
        }
        return key
    }

    /// The key the answer `key` had before its calendar's choice: a recording that failed then waits under it.
    public func earlierAnswerKey(_ key: String) -> String? {
        for (ref, move) in calendarMoves {
            let now = ":\(move.to.utf8.count):\(move.to)"
            guard key.hasPrefix("\(ref):answer:"), key.hasSuffix(now) else { continue }
            return String(key.dropLast(now.count)) + ":\(move.from.utf8.count):\(move.from)"
        }
        return nil
    }

    /// He leaves card `ref` to choose its calendar, which changes its version: what he wrote for it is still his answer.
    public func choosesCalendar(_ ref: String, cardVersion: String?) { calendarSteps[ref] = cardVersion }

    /// A refusal leaves the exact submitted text editable. A later receipt cannot clear a different answer.
    @discardableResult
    public func settleCardAnswer(
        _ submission: DraftEditSubmission, request: AnswerRequest, as outcome: ActionState<ActionProof>
    ) -> Bool {
        guard outcome.isConfirmed(isSend: false) || queued.entry(for: request.ref)?.request == request,
            captureDraftEditSubmission() == submission
        else { return false }
        endDraftEdit(request.ref)
        return true
    }

    /// The microphone finished after he closed this answer or opened another one.
    public func holdTranscript(_ words: String, for key: String) {
        let key = currentAnswerKey(key)
        func joined(_ previous: String) -> String { previous.isEmpty ? words : previous + " " + words }
        if let open = draftEdits.values.first(where: { $0.edit.isAnsweringCard && $0.edit.composerKey == key }) {
            draftEdits[open.edit.ref]?.bubbles[0].words = joined(open.bubbles[0].words)
        } else {
            heldAnswers[key] = joined(heldAnswers[key] ?? "")
        }
    }

    private func dropReplaced(_ ref: String) {
        if let saved = savedEdits[ref], saved.isTaken, saved.isReplaced { savedEdits[ref] = nil }
    }

    private func openDraftEdit(in chat: ChatPageTarget?) -> OpenDraftEdit? {
        draftEdits.values.first { $0.chat == chat }
    }

    /// Captures a field's edit session and exact visible words at Send tap time.
    public func captureDraftEditSubmission(in chat: ChatPageTarget? = nil) -> DraftEditSubmission? {
        openDraftEdit(in: chat)?.submission
    }

    // MARK: Draft edit lifecycle

    /// An edit of the same words already open is the same one, wherever it was: it moves here with its words, session and
    /// hold, on this card version and message. Any other edit in the destination is set aside, its words kept.
    /// Manual edits share one hold per matter until the last edit ends.
    public func beginDraftEdit(_ edit: DraftEdit, in chat: ChatPageTarget? = nil) {
        if let other = draftEdit(in: chat), other.ref != edit.ref { setAsideDraftEdit(other.ref) }
        var edit = edit
        // The page still shows the version his last Done replaced: this edit is of the one it made.
        if !edit.isAnsweringCard, isSavingEdit(of: edit.ref, cardVersion: edit.cardVersion),
            let made = savedEdits[edit.ref]?.made
        {
            edit.cardVersion = made
        }
        if var open = draftEdits[edit.ref], open.edit.kind == edit.kind,
            !edit.isAnsweringCard || open.edit.cardVersion == edit.cardVersion
        {
            // Life's field translates nothing: what each message says goes there as his words.
            if chat == nil { (open.bubbles, open.isTranslated) = (open.submission.untranslated.bubbles, false) }
            (open.chat, open.edit) = (chat, edit)
            draftEdits[edit.ref] = open
            return
        }
        setAsideDraftEdit(edit.ref)
        let isHeld = edit.matter.map(isHolding) ?? false
        let bubbles =
            switch edit.kind {
            case .byHand(let original): original.map { ComposerBubble(drafted: $0) }
            case .byWords, .toWrite: [ComposerBubble(words: heldChanges.removeValue(forKey: edit.ref) ?? "")]
            case .answeringCard:
                [ComposerBubble(words: heldAnswers.removeValue(forKey: edit.composerKey) ?? "")]
            }
        var open = OpenDraftEdit(edit: edit, chat: chat, session: UUID(), bubbles: bubbles)
        if edit.isByHand, let kept = keptEdits.removeValue(forKey: edit.ref) { open.takeBack(kept) }
        draftEdits[edit.ref] = open
        guard edit.isByHand, let matter = edit.matter, !isHeld else { return }
        matterTakes[matter] = lease.reuse(matter, pairing: pairing) ?? takeMatter(matter, pairing: pairing)
    }

    /// From his own writing to asking Life for a change. What he changed is Life's to change too, so it is saved first:
    /// the submission to save, the ask opening once that is on its way; nil when it opened at once.
    public func askForChange(_ edit: DraftEdit, in chat: ChatPageTarget? = nil) -> DraftEditSubmission? {
        guard var open = openDraftEdit(in: chat), open.edit.ref == edit.ref, open.edit.isByHand else {
            beginDraftEdit(edit, in: chat)
            return nil
        }
        open.restoreEmptied()
        draftEdits[edit.ref] = open
        guard !open.submission.changed.isEmpty else {
            beginDraftEdit(edit, in: chat)
            return nil
        }
        var submission = open.submission
        submission.next = edit
        return submission
    }

    /// The field leaves this edit for something else, or its draft for a discard he may undo: his unsaved words wait until
    /// he comes back to it.
    public func setAsideDraftEdit(_ ref: String) {
        guard var open = draftEdits[ref] else { return }
        open.restoreEmptied()
        switch open.edit.kind {
        case .answeringCard:
            let words = open.bubbles.first?.words ?? ""
            heldAnswers[open.edit.composerKey] = words.isEmpty ? nil : words
        case .byWords, .toWrite:
            heldChanges[ref] = open.bubbles.first?.words
        case .byHand:
            if !open.submission.changed.isEmpty { keptEdits[ref] = open.submission }
        }
        endDraftEdit(ref)
    }

    /// Life did not take his edit. Still writing in that draft, what he saved joins what he writes now, all unsaved
    /// again; else it opens again as he had it, or waits when its field holds another draft.
    private func putBack(_ saved: SavedEdit) {
        let (mine, ref) = (saved.submission, saved.submission.edit.ref)
        if var open = draftEdits[ref], open.edit.isByHand {
            let newer = open.submission.changed
            open.takeBack(mine, except: newer)
            // Begun over the words Life refused: they are his, not the draft's.
            if open.edit.cardVersion == mine.edit.cardVersion {
                open.edit = DraftEdit(
                    ref: ref, title: open.edit.title, matter: open.edit.matter, kind: mine.edit.kind,
                    cardVersion: mine.edit.cardVersion, bubble: open.edit.bubble)
            }
            draftEdits[ref] = open
            return
        }
        keptEdits[ref] = mine
        if draftEdit(in: saved.chat).map({ $0.ref == ref }) ?? true { beginDraftEdit(mine.edit, in: saved.chat) }
    }

    /// Life did not take the change he asked for: it opens again with his words, or waits when the field is taken.
    public func putBackChange(_ mine: DraftEditSubmission, in chat: ChatPageTarget? = nil) {
        heldChanges[mine.edit.ref] = mine.words.first
        if draftEdit(in: chat) == nil { beginDraftEdit(mine.edit, in: chat) }
    }

    /// Whether an open hand edit names `matter`: its hold is his.
    private func isHolding(_ matter: String) -> Bool {
        draftEdits.values.contains { $0.edit.isByHand && $0.edit.matter == matter }
    }

    /// After hand-back, acquire only for the same pairing and take with a manual edit still awaiting work.
    private func takeMatter(_ matter: String, pairing startPairing: Int) -> MatterHoldLease.Take {
        lease.take(matter, pairing: startPairing) { [weak self] token in
            guard let self else { return false }
            return startPairing == pairing && matterTakes[matter]?.token == token && isHolding(matter)
                && !draftEdits.values.contains {
                    $0.edit.matter == matter && self.committingDraftSessions[$0.session] != nil
                }
        }
    }

    /// Leaves the edit open in a field (`chat`, nil for Life's). For a card answer, words are set aside so tapping
    /// that answer again restores them.
    public func cancelDraftEdit(in chat: ChatPageTarget? = nil) {
        guard let edit = draftEdit(in: chat) else { return }
        if edit.isAnsweringCard {
            setAsideDraftEdit(edit.ref)
            return
        }
        (heldChanges[edit.ref], keptEdits[edit.ref]) = (nil, nil)
        endDraftEdit(edit.ref)
    }

    /// The draft `ref` went (sent, removed, replaced by another) while he wrote in it: the edit closes. What he wrote in a
    /// chat's composer waits in `strandedEdits`, never among the words he can send.
    public func draftGone(_ ref: String) {
        keptEdits[ref] = nil
        guard let open = draftEdits[ref] else { return }
        if let chat = open.chat {
            let mine = open.submission
            let words = (mine.edit.isByHand ? mine.changed.map { mine.words[$0] } : mine.words)
                .joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            strand(words, in: chat)
        }
        endDraftEdit(ref)
    }

    /// What he wrote for a draft that went, kept to copy.
    public func strand(_ words: String, in chat: ChatPageTarget) {
        if !words.isEmpty { strandedEdits[chat] = words }
    }

    /// He copied the words of an edit whose draft went, or let them go.
    public func forgetStrandedEdit(in chat: ChatPageTarget) { strandedEdits[chat] = nil }

    /// The draft `ref` is discarded, its Undo over: nothing he wrote in it comes back, even if a save on its way fails.
    public func forgetDraftEdit(_ ref: String) {
        (heldChanges[ref], keptEdits[ref], savedEdits[ref]) = (nil, nil, nil)
        let prefix = "\(ref):"
        heldAnswers = heldAnswers.filter { !$0.key.hasPrefix(prefix) }
        calendarMoves[ref] = nil
        if asked?.submission.edit.ref == ref { asked = nil }
        endDraftEdit(ref)
    }

    /// Release only the final manual edit’s acquired hold, on the same pairing and without a newer edit.
    private func endDraftEdit(_ ref: String) {
        guard let open = draftEdits.removeValue(forKey: ref), open.edit.isByHand, let matter = open.edit.matter,
            !isHolding(matter), let take = matterTakes.removeValue(forKey: matter)
        else { return }
        lease.release(take, of: matter) { [weak self] in self?.matterTakes[matter]?.token == take.token }
    }

    /// His words sent from a field (`chat`, nil for Life's; `text`, the field's own text when given): by hand, one
    /// answer saving every message he changed; by words, what to change, kept as `sentChange` until
    /// `changeSettled`. Nil when a bubble is empty, when another answer is already running on the card (`isCardBusy`),
    /// or when a hand edit is unchanged (handed back, as Cancel).
    public func commitDraftEdit(_ text: String? = nil, in chat: ChatPageTarget? = nil, isCardBusy: Bool = false)
        -> AnswerRequest?
    {
        draftEdit(in: chat).flatMap { commitDraftEdit($0.ref, text: text, isCardBusy: isCardBusy) }
    }

    /// Commit only the session and text seen at Send. A newer edit remains open.
    private func commitDraftEdit(
        _ ref: String, text: String?, isCardBusy: Bool, expected: DraftEditSubmission? = nil
    ) -> AnswerRequest? {
        guard !isCardBusy, var open = draftEdits[ref] else { return nil }
        if let expected, expected.session != open.session || expected.words != open.bubbles.map(\.words) { return nil }
        if let text, let i = open.active { open.bubbles[i].words = text }
        guard let going = open.submission.going, !going.isEmpty else { return nil }
        switch open.edit.kind {
        case .byHand:
            let changed = open.submission.changed
            guard !changed.isEmpty else {
                endDraftEdit(ref)
                return nil
            }
            // Sent, his edit keeps the matter his: no hand-back, the take forgotten once no open edit names it.
            draftEdits[ref] = nil
            savedEdits[ref] = SavedEdit(submission: open.submission, chat: open.chat, words: going)
            if let matter = open.edit.matter, !isHolding(matter), let take = matterTakes.removeValue(forKey: matter) {
                lease.keep(matter, token: take.token)
            }
            if let next = expected?.next { beginDraftEdit(next, in: open.chat) }
            return .editing(
                ref,
                bubbles: changed.map { .init(i: $0, text: going[$0].text, translation: going[$0].translation) },
                cardVersion: open.edit.cardVersion)
        case .byWords:
            draftEdits[ref] = nil
            sentChange = SentChange(ref: ref, words: going[0].text)
            asked = (open.submission, open.chat)
            return .revising(ref, going[0].text, cardVersion: open.edit.cardVersion)
        case .toWrite, .answeringCard:
            // Not a draft revision: `.toWrite` asks Life on the chat page; `.answeringCard` goes through `answerTapped`.
            return nil
        }
    }

    /// Fence reacquisition while waiting for hand-back. Recheck pairing, session, text and card availability.
    @preconcurrency
    public func waitForHandBackAndCommit(
        _ submission: DraftEditSubmission, isCardBusy: @MainActor () -> Bool = { false }
    ) async -> AnswerRequest? {
        let (startPairing, ref) = (pairing, submission.edit.ref)
        committingDraftSessions[submission.session] = ref
        if submission.edit.isByHand { await waitForMatterHandBack(submission.edit.matter) }
        committingDraftSessions.removeValue(forKey: submission.session)
        guard startPairing == pairing else { return nil }
        if let request = commitDraftEdit(
            ref, text: nil, isCardBusy: isCardBusy(), expected: submission)
        {
            return request
        }
        if submission.edit.isByHand, let matter = submission.edit.matter,
            draftEdits[ref]?.session == submission.session, !lease.isTaking(matter)
        {
            matterTakes[matter] = takeMatter(matter, pairing: startPairing)
        }
        return nil
    }

    /// Finish a pending hand-back before sending so the Mac cannot apply it after the edit.
    public func waitForMatterHandBack(_ matter: String?) async { await lease.waitForHandBack(matter) }

    /// His words on what to change in the card `ref`, while on their way.
    public func sentChange(_ ref: String) -> String? { sentChange?.ref == ref ? sentChange?.words : nil }

    /// Life answered his change: the card now carries it, or says why not and his words are back with him.
    /// Taken, `made` is the version it made: an edit begun meanwhile is of that one.
    public func changeSettled(_ ref: String, isTaken: Bool, made: String? = nil) {
        if sentChange?.ref == ref { sentChange = nil }
        if let mine = asked, mine.submission.edit.ref == ref {
            asked = nil
            if !isTaken { putBackChange(mine.submission, in: mine.chat) }
            return
        }
        guard var saved = savedEdits[ref], !saved.isTaken else { return }
        guard isTaken else {
            savedEdits[ref] = nil
            putBack(saved)
            return
        }
        (saved.isTaken, saved.made) = (true, made)
        savedEdits[ref] = saved
        dropReplaced(ref)
        if let made, draftEdits[ref]?.edit.cardVersion == saved.submission.edit.cardVersion {
            draftEdits[ref]?.edit.cardVersion = made
        }
    }
}
