import Foundation
import LifeCache
import LifeReadState
import LifeWire
import Wire

extension ThreadRequests {
    // MARK: Opened ask registry

    /// Only the top mounted Ask page can be targeted. While loading or after closing it hides every page beneath it.
    public func openRef(onTop pages: [UUID]) -> String? {
        pages.last { openedAsks[$0] != nil }.flatMap(openedAsk(for:))
    }

    /// Registers a newly mounted Ask page.
    public func registerOpenedAsk(id: UUID, isCard: Bool = true) { openedAsks.register(id, isCard: isCard) }

    /// Ignore dismissed pages. Clearing a target ends its draft and naming session.
    public func changeOpenedAsk(id: UUID, _ change: CardViewResolution.OpenedAskChange) {
        let before = openedAsks.change(id, change)
        guard change == .clear || change == .unresolve, let ref = before else { return }
        if change == .clear || draftEdits[ref]?.chat == nil { setAsideDraftEdit(ref) }
        if naming == ref { (naming, namingWords) = (nil, "") }
    }

    /// Removes `id` on dismissal so any card underneath regains focus.
    public func closeOpenedAsk(id: UUID) {
        resolutions[id] = nil
        openedAsks.remove(id)
        pushedCards.pruneWithdrawn(keeping: Set(openedAsks.cardRefs.map(latestRef(from:))))
    }

    /// Reconciles mounted Ask pages on Life's stack: closes dismissed pages and ends naming or Life-field
    /// draft edits (releasing their Matter hold) only when their owning page is no longer mounted.
    public func reconcileMountedAskPages(mountedIDs: Set<UUID>, mountedRefs: Set<String>) {
        for id in openedAsks.ids where !mountedIDs.contains(id) {
            closeOpenedAsk(id: id)
        }
        if let naming, !mountedRefs.contains(naming) {
            self.naming = nil
            self.namingWords = ""
        }
        if let edit = draftEdit(), edit.isAnsweringCard || !mountedRefs.contains(edit.ref) {
            setAsideDraftEdit(edit.ref)
        }
    }

    /// The resolved ref for a specific mounted Ask presentation `id`, or `nil` once settled, withdrawn, or closed.
    public func openedAsk(for id: UUID) -> String? {
        guard let page = openedAsks[id], !page.isSettled, let ref = page.ref, !(page.isCard && isClosedCard(ref))
        else { return nil }
        return ref
    }

    /// What Ask page `id` shows, answered or withdrawn too, by the card that replaced it; `nil` on "Already handled".
    public func shownAsk(for id: UUID) -> String? {
        openedAsks[id]?.ref.map(latestRef(from:))
    }

    private func isClosedCard(_ ref: String) -> Bool {
        isWithdrawn(ref) || ask(latestRef(from: ref))?.isAnswerable == false
    }

    /// Whether the mounted overlay `id` has settled ("Already handled") or its card was withdrawn or closed.
    public func isOpenedAskSettled(id: UUID) -> Bool {
        guard let page = openedAsks[id] else { return false }
        return page.isSettled || (page.isCard && (page.ref.map(isClosedCard) ?? false))
    }

    // MARK: Queued answers

    /// True while a queued answer for `ref` is actively sending (either in `flush` or already `.running`).
    public func isSavingQueued(_ ref: String) -> Bool {
        flushingRef == ref || inFlightQueuedRefs.contains(ref)
    }

    /// Whether the queued answer row of `ref` shows it going (a spinner, "Saving…", no Cancel): its flush is sending
    /// it, or its answer is running. Every place that draws a queued answer reads it here: the card page and every
    /// draft card (the matter page, the chat page).
    public func isSendingQueued(_ ref: String, isAnswerRunning: Bool) -> Bool {
        isSavingQueued(ref) || isAnswerRunning
    }

    /// An answer settles the card only if Life confirmed it and the request leaves nothing open.
    public static func settles(by request: AnswerRequest, as state: ActionState<ActionProof>) -> Bool {
        state.isConfirmed(isSend: false) && !request.leavesOpen
    }

    /// `shown` as he left it, settled by `request` at `at`, until Life's read says otherwise.
    public func keepAnswered(_ shown: RequestThreadItem, by request: AnswerRequest, at: Date, pairing: Int) {
        guard pairing == self.pairing else { return }
        inFlightQueuedRefs.remove(shown.ref)
        localRemainders.removeValue(forKey: shown.ref)
        // Answered: words still being written never wait there for his Undo, which opens the same version.
        calendarMoves[shown.ref] = nil
        let answered = shown.answered(request, at: at)
        // A matter-only check settles on its matter: a matter id in `answeredAsks` would route as an ask.
        if ask(shown.ref) == nil,
            let matter = matterChecks.first(where: { $0.value.contains { $0.ref == shown.ref } })?.key
        {
            matterChecks[matter] = matterChecks[matter]?.map { $0.ref == shown.ref ? answered : $0 }
        } else {
            answeredAsks[shown.ref] = answered
        }
    }

    /// His Undo: the ask is Life's again; a matter-only check is open again on its matter, as its page's read had it.
    public func unsettle(_ ref: String) {
        answeredAsks[ref] = nil
        namedVoices.removeAll { $0.ref == ref }
        matterChecks = matterChecks.mapValues {
            $0.map { $0.ref == ref ? $0.requestForOwner.map(RequestThreadItem.init(requestForOwner:)) ?? $0 : $0 }
        }
    }

    /// His answer kept for when Life (`origin`, `clientID`) is back, under its tap's key.
    public func queue(_ request: AnswerRequest, origin: URL, clientID: String, at: Date) {
        queued.add(request, key: taps.key(for: request), origin: origin, clientID: clientID, at: at)
        saveQueued()
    }

    /// Cancels a queued answer taken while out of reach so the card returns to its choices (SHARED-RULES §5).
    /// Ignored if that entry is already saving (`isSavingQueued(ref)`) so the card never reopens while its send lands.
    public func cancelQueued(_ ref: String) {
        guard !isSavingQueued(ref), queued.holds(ref) else { return }
        queued.remove(ref)
        namedVoices.removeAll { $0.ref == ref }
        saveQueued()
    }

    /// Flush in order by tap key. Drop stale or unpaired answers, retry only failures without an effect.
    public func flush(
        origin: URL, clientID: String, now: () -> Date = Date.init,
        send: (QueuedAnswers.Entry) async -> ActionState<ActionProof>
    ) async {
        restoreQueuedIfNeeded()
        guard cache == nil || restoredQueue, !isFlushing, !queued.entries.isEmpty else { return }
        isFlushing = true
        defer {
            flushingRef = nil
            isFlushing = false
        }
        var (sent, dropped) = (0, 0)
        let pairing = pairing
        for entry in queued.entries {
            let ref = entry.request.ref
            // Re-check live queue state and tap key before sending: the owner may have cancelled or replaced this entry
            // while an earlier queued answer was awaiting Life's reply.
            guard queued.holds(ref), queued.entry(for: ref)?.key == entry.key else { continue }
            let expired: Bool = entry.request.until.map { (Date(wire: $0) ?? .distantPast) <= now() } ?? false
            guard !expired, entry.origin == origin, !entry.clientID.isEmpty, entry.clientID == clientID else {
                queued.remove(ref)
                dropped += 1
                continue
            }
            flushingRef = ref
            let (shown, state) = (ask(ref), await send(entry))
            if flushingRef == ref { flushingRef = nil }
            // Another Life, or none, since this one went: nothing of the old queue touches the new one.
            guard pairing == self.pairing else { return }
            if let shown, Self.settles(by: entry.request, as: state) {
                keepAnswered(shown, by: entry.request, at: entry.at, pairing: pairing)
            }
            switch state {
            case .succeeded:
                inFlightQueuedRefs.remove(ref)
                sent += 1
            case .running:
                // Keep the entry in the saving state so Cancel cannot reappear while the in-flight send lands.
                inFlightQueuedRefs.insert(ref)
                continue
            case .failed(let failure, _) where failure.retry == .allowed && failure.mayHaveHappened == false:
                inFlightQueuedRefs.remove(ref)
                continue
            default:
                inFlightQueuedRefs.remove(ref)
                dropped += 1
            }
            if queued.entry(for: ref)?.key == entry.key { queued.remove(ref) }
        }
        saveQueued()
        if sent + dropped > 0 { caughtUp = Catchup(sent: sent, dropped: dropped) }
    }

    private func saveQueued() {
        restoreQueuedIfNeeded()
        if restoredQueue { cache?.storeJSON(queued, key: Self.queuedKey) }
    }

    // MARK: Naming

    /// Starts naming who `requestForOwner` is about: the Ask Life field becomes the search.
    public func startNaming(_ requestForOwner: RequestForOwner) {
        (namingWords, naming) = ("", requestForOwner.ref)
    }

    /// End naming: the field stops searching people.
    public func endNaming() {
        (naming, namingWords) = (nil, "")
    }

    /// A voice's answer Life took or kept for later, remembered for the list, replacing an earlier answer to the same
    /// voice; never before it was taken, so an answer Life refused is never shown as named.
    public func named(_ requestForOwner: RequestForOwner, who: String?) {
        guard let who, requestForOwner.group == .voice else { return }
        let heard = requestForOwner.clips.max { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }
        namedVoices.removeAll { $0.ref == requestForOwner.ref }
        namedVoices.append(NamedVoice(ref: requestForOwner.ref, who: who, heard: heard))
    }

    /// Suggest likely matches first, exclude the owner and allow a new person for an unmatched name.
    public func namingPeople(for requestForOwner: RequestForOwner, among people: PeopleList?) -> (
        suggested: [Party], others: [Party], newName: String?
    ) {
        let words = namingWords.trimmingCharacters(in: .whitespacesAndNewlines)
        // Close people head the list and come again under their letter: each once.
        var seen = Set<String>()
        let everyone = (people?.sections(kind: .people, query: words).flatMap(\.rows).map(\.party) ?? [])
            .filter { seen.insert($0.ref).inserted }
        let suggested = requestForOwner.namingSuggestions.filter {
            !$0.isOwner && (words.isEmpty || $0.name.localizedStandardContains(words))
        }
        let others = Array(
            requestForOwner.peopleToPick(among: everyone).dropFirst(requestForOwner.namingSuggestions.count))
        let isNamed = (suggested + others).contains { $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame }
        return (suggested, others, words.isEmpty || isNamed ? nil : words)
    }

    /// While naming, Send picks an exact match or proposes a new person. Otherwise it returns nil.
    public func typedName(among people: PeopleList?) -> (
        requestForOwner: RequestForOwner, answer: AnswerRequest?, who: String
    )? {
        guard let ref = naming, let requestForOwner = ask(ref)?.requestForOwner else { return nil }
        let (suggested, others, newName) = namingPeople(for: requestForOwner, among: people)
        if let newName { return (requestForOwner, requestForOwner.answer(naming: .name(newName)), newName) }
        let words = namingWords.trimmingCharacters(in: .whitespacesAndNewlines)
        let match = (suggested + others).first { $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame }
        return match.map { (requestForOwner, requestForOwner.answer(naming: .person($0.ref)), $0.name) }
    }
}
