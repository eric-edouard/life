import LifeConnector
import SwiftUI
import UIKit

/// What opens inside the full-screen Ask view (`OutsideThread.ask`).
struct AskPresentation: Identifiable {
    enum Kind {
        case ref(String)
        case notification(pushId: String, kept: String?, origin: String?)
        case voices(selectedRef: String?)
        /// Guessed people, one card after the other: an answer moves on to the next still open.
        case people([String])
    }

    let id = UUID()
    let kind: Kind
    /// Non-nil when opened from a chat link (enables smooth source-frame zoom + progressive backdrop blur).
    /// Nil when opened from a push notification (opens immediately with zero chat flash).
    let sourceID: String?

    static func ref(_ ref: String, sourceID: String? = nil) -> Self {
        Self(kind: .ref(ref), sourceID: sourceID)
    }

    static func notification(pushId: String, kept: String?, origin: String?) -> Self {
        Self(kind: .notification(pushId: pushId, kept: kept, origin: origin), sourceID: nil)
    }

    static func people(_ refs: [String], sourceID: String? = nil) -> Self {
        Self(kind: .people(refs), sourceID: sourceID)
    }

    static func voices(selectedRef: String? = nil, sourceID: String? = nil) -> Self {
        Self(kind: .voices(selectedRef: selectedRef), sourceID: sourceID)
    }
}

/// Full-screen Ask view: clean editorial hierarchy with zero duplicated lines and zero generic icon-disc clutter.
/// Draft Messages open with a spacious chat strip, inline hand-edit/dictation, matter jump link,
/// and floating bottom action bar. Follows `replacedBy` on hand-edits and redrafts. Never auto-opens the keyboard.
struct AskFullScreenView: View {
    let presentation: AskPresentation
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.closeOverlay) private var closeOverlay

    @State private var resolvedRef: String?
    @State private var isLoading = false
    @State private var isNotFound = false

    @State private var words = ""
    @State private var isConfirmingUndo = false
    /// The option his tap answered (`AnswerPills.later` for Later): its pill spins, then settles.
    @State private var tapped: String?
    @State private var rated: Reaction?
    @State private var isRatingClosed = false
    @State private var earlierDraft: String?
    @State private var keptCheck: Check?
    @State private var keptTo: String?
    /// His "Change something…" on its way, until Life's card carries it as `revision`.
    @State private var sentChange: String?
    @State private var quickEdits = DraftChangeSection.QuickEdits()

    private var isEditingThisDraft: Bool {
        guard let ref = ask?.ref ?? activeRef else { return false }
        return life.draftEdit?.ref == ref
    }

    private var activeRef: String? {
        if let resolvedRef { return resolvedRef }
        if case .ref(let ref) = presentation.kind { return ref }
        return nil
    }

    private var ask: ThreadAsk? { activeRef.flatMap { life.ask(life.latestRef(from: $0)) } }

    /// The guessed person after this one still open, when going through them.
    private var nextPerson: String? {
        guard case .people(let refs) = presentation.kind, let current = resolvedRef,
            let at = refs.firstIndex(of: current)
        else { return nil }
        return refs[(at + 1)...].first { life.ask($0)?.isAnswerable == true }
    }

    private var topRightMeta: String? {
        if case .people(let refs) = presentation.kind, let at = resolvedRef.flatMap(refs.firstIndex(of:)) {
            return "\(at + 1) of \(refs.count)"
        }
        guard let ask else { return nil }
        if let deadline = ask.check?.deadline {
            return deadline.relativeDay(now: life.now())
        }
        if ask.check?.draft != nil {
            return "Draft"
        }
        return nil
    }

    var body: some View {
        switch presentation.kind {
        case .voices(let selectedRef):
            ZoomPageShell(sourceID: presentation.sourceID, trailingLabel: "Voices") {
                VoicesFullScreenContent(initialRef: selectedRef)
            }
            .onAppear { resignKeyboard() }
        case .ref, .notification, .people:
            askShell
                .onAppear {
                    resignKeyboard()
                    seedInitialAsk()
                }
                .onDisappear {
                    if let ref = activeRef, life.openedAskRef == ref { life.openedAskRef = nil }
                    if isEditingThisDraft { life.cancelDraftEdit() }
                }
                .task(id: autoReturnToken) {
                    guard autoReturnToken != nil else { return }
                    try? await Task.sleep(for: .seconds(1))
                    guard !Task.isCancelled, !isConfirmingUndo, !isEditingThisDraft else { return }
                    if let next = nextPerson {
                        (tapped, sentChange) = (nil, nil)
                        Motion.animate { open(next) }
                    } else {
                        closeOverlay()
                    }
                }
                .onChange(of: activeRef.map(life.latestRef(from:)), initial: true) { _, latest in
                    guard let latest, latest != resolvedRef else { return }
                    (tapped, sentChange) = (nil, nil)
                    open(latest)
                }
                // A new draft on the same card or on the card that replaced it: the one before stays above it.
                .onChange(of: ask?.check?.draft?.text ?? keptCheck?.draft?.text) { old, new in
                    if let old, new != nil, old != new { Motion.animate { earlierDraft = old } }
                }
                .onChange(of: ask?.check?.ref, initial: true) {
                    if let check = ask?.check { keptCheck = check }
                    if let to = ask?.check?.draft?.to { keptTo = to }
                }
                .onChange(of: ask.map(hasRating) ?? false, initial: true) { _, showing in
                    if showing, let ref = ask?.ref { life.keepRatingOffered(on: ref) }
                }
                .task(id: presentation.id) {
                    await resolveIfNeeded()
                }
        }
    }

    /// Non-nil once the user's answer or outgoing send is confirmed done: drives the 1-second settle -> auto-return.
    private var autoReturnToken: String? {
        guard let ask, let tapped, !isConfirmingUndo, !isEditingThisDraft else { return nil }
        let check = ask.check ?? keptCheck
        let isSend = check?.options.first { $0.id == tapped }?.outgoing == true
        guard AskActionsSection.isConfirmed(life.state(of: .answer(ref: ask.ref)), isSend: isSend) else { return nil }
        return "\(ask.ref):\(tapped)"
    }

    private var askShell: some View {
        ZoomPageShell(
            sourceID: presentation.sourceID,
            trailingLabel: topRightMeta
        ) {
            if let ask {
                askBody(ask)
            } else if isNotFound {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    NoticeBlock(
                        title: "Already handled",
                        message: "This ask is no longer waiting on you.",
                        isSettled: true,
                        mark: .tick
                    )
                    Button("Back to chat") { closeOverlay() }
                        .buttonStyle(.pill(.quiet))
                }
                .padding(.top, Metrics.Spacing.xl)
            } else {
                // The card's shape while Life reads it: title, what it says, its answers.
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text("A card from Life is opening").font(.profileName)
                    Text("What it asks and why, in a few lines of text, while Life reads the card.").font(.threadBody)
                    TintPill(title: "Answer")
                }
                .redacted(reason: .placeholder)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Opening")
                .padding(.top, Metrics.Spacing.s)
            }
        }
    }

    // MARK: Resolution

    private func seedInitialAsk() {
        switch presentation.kind {
        case .ref(let ref):
            open(ref)
        case .notification(let pushId, let kept, let origin):
            if let cached = life.cachedNotifiedAsk(pushId: pushId, kept: kept, origin: origin) {
                open(cached.ref)
            } else {
                isLoading = true
            }
        case .people(let refs):
            if let first = refs.first(where: { life.ask($0)?.isAnswerable == true }) {
                open(first)
            } else {
                isNotFound = true
            }
        case .voices:
            break
        }
    }

    private func resolveIfNeeded() async {
        switch presentation.kind {
        case .ref(let ref):
            open(ref)
            if life.ask(ref) == nil {
                isLoading = true
                await life.refreshItems()
                isLoading = false
                if life.ask(ref) == nil { isNotFound = true } else { open(ref) }
            }
        case .notification(let pushId, let kept, let origin):
            isLoading = resolvedRef == nil
            if let ref = await life.resolveNotifiedAsk(pushId: pushId, kept: kept, origin: origin) {
                open(ref)
                isNotFound = false
            } else if resolvedRef == nil {
                isNotFound = true
            }
            isLoading = false
        case .voices, .people:
            break
        }
    }

    /// Shows `ref`, or the newest card that replaced it, and tells the field which ask is open.
    private func open(_ ref: String) {
        let latest = life.latestRef(from: ref)
        resolvedRef = latest
        life.openedAskRef = latest
    }

    private func resignKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    // MARK: Editorial Content

    @ViewBuilder private func askBody(_ ask: ThreadAsk) -> some View {
        let check = ask.check
        let look = check.map(AskLook.init)
        let title = look?.title(fallback: ask.title) ?? ask.title
        let outcome = outcome(of: ask)
        let state = itemState(of: ask, outcome: outcome)
        let action = life.state(of: .answer(ref: ask.ref))
        // Answered on this screen: the card keeps its whole shape, its controls off, until it returns to the chat.
        let isAnswered = tapped != nil && tapped != AnswerPills.later && !ask.isAnswerable
        let isShown = (ask.isAnswerable || isAnswered) && !life.isQueued(ask.ref)

        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            editorialHeader(ask: ask, check: check, look: look, title: title, state: state, outcome: outcome)

            // What and why first: a draft's reason sits under its title, then the chat, all one scroll.
            if let check, check.draft != nil,
                let why = check.context?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            {
                MarkdownView(text: why, paragraph: .threadBody, tone: Palette.fg)
            }

            if let earlierDraft, ask.isAnswerable {
                EarlierDraftRow(words: earlierDraft, face: look?.face, icon: .bubble)
            }

            if let check, check.draft != nil {
                DraftChangeSection(
                    ask: ask, check: check, action: action, isEditingThisDraft: isEditingThisDraft,
                    isAnswered: isAnswered, sentChange: $sentChange, tapped: $tapped, quickEdits: $quickEdits)
                if isShown {
                    askExtras(ask: ask, check: check, look: look)
                        .disabled(isAnswered || action.isRunning)
                }
            } else if let check, isShown {
                nonDraftLead(check: check, title: title)
                askExtras(ask: ask, check: check, look: look)
                    .disabled(isAnswered || action.isRunning)
            } else if !ask.question.isEmpty, ask.question != title {
                Text(ask.question)
                    .font(.threadBody)
                    .foregroundStyle(Palette.fg)
                    .textSelection(.enabled)
            }

            // Option A: primary Ask actions sit inline right beneath the draft / card, above the persistent AskField;
            // while he names who it is, the people to pick stand in their place.
            if life.naming == ask.ref, let check = check ?? keptCheck {
                naming(check)
            } else {
                // Keyed by the card: going through people, the next one starts fresh (no Later menu left open).
                AskActionsSection(
                    ask: ask, check: check ?? keptCheck, action: action, tapped: tapped, words: words,
                    isRedoing: (check ?? keptCheck)?.change(sent: sentChange)?.state == .redoing,
                    isEditingThisDraft: isEditingThisDraft, isConfirmingUndo: $isConfirmingUndo,
                    answer: { id in answer(id, ask: ask) },
                    later: { until in later(ask, until: until) },
                    undo: { undoTapped(ask) }
                )
                .id(ask.ref)
            }

            if hasRating(ask) {
                RatingRow(
                    picked: rated,
                    pick: { reaction in
                        Task {
                            await life.answer(.rating(ask.ref, RatingMark.of(reaction)))
                            if case .succeeded = life.state(of: .answer(ref: ask.ref)) {
                                rated = reaction
                            } else if life.isQueued(ask.ref) {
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

    @ViewBuilder private func editorialHeader(
        ask: ThreadAsk, check: Check?, look: AskLook?, title: String, state: ItemState, outcome: AnswerOutcome?
    ) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            // Easy one-tap jump from any Ask into its full-screen Matter view.
            if let matterId = check?.matterID ?? keptCheck?.matterID {
                let matterName = check?.shownMatter?.name ?? keptCheck?.shownMatter?.name ?? "Matter"
                MatterBreadcrumbLink(title: matterName) { zoomID in
                    door?.open(.matter(MatterPresentation(matterId: matterId, title: matterName, sourceID: zoomID)))
                }
            }

            // Only show a real person's face or network mark when meaningful (never a generic icon disc).
            // A draft names its chat in its head, a person check its person in its identity row.
            if check?.draft == nil, !(check?.group == .guessedPerson && check?.networkIdentity != nil) {
                if case .party(let party)? = look?.face {
                    HStack(spacing: Metrics.Spacing.s) {
                        Face(party: party, size: Metrics.Spacing.xl)
                        Text(party.name)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }
                } else if case .network(let network)? = look?.face {
                    NetworkMark(network: network, size: Metrics.Spacing.xl)
                }
            }

            Text(title)
                .font(.profileName)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)

            if let badge = stateBadgeLine(of: ask, look: look, outcome: outcome) {
                statusSubtitle(line: badge, state: state)
            }
        }
    }

    @ViewBuilder private func statusSubtitle(line: String, state: ItemState) -> some View {
        HStack(spacing: Metrics.Spacing.xs) {
            if state == .settled {
                Glyph(.tick, size: 13)
                    .foregroundStyle(Palette.ok)
                    .accessibilityLabel("Settled")
            } else if state == .queued {
                Glyph(.clock, size: 13)
                    .foregroundStyle(Palette.muted)
            } else if case .looking = state {
                Spinner(size: .small)
                    .foregroundStyle(Palette.muted)
            }
            Text(line)
                .font(.line)
                .foregroundStyle(Palette.muted)
        }
    }

    /// Lead question and supporting context for non-draft asks (never duplicates `AskLook`'s person-picker prompt).
    @ViewBuilder private func nonDraftLead(check: Check, title: String) -> some View {
        let questionText = check.question.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasPersonPicker = check.options.contains { $0.takes == .person }
        let showsLeadQuestion =
            !questionText.isEmpty && questionText != title && check.group != .ending && !hasPersonPicker
        if showsLeadQuestion {
            Text(questionText)
                .font(.threadBody)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }

        if let contextText = deduplicatedContext(of: check, excluding: [title, questionText]) {
            MarkdownView(text: contextText, paragraph: .threadBody, tone: Palette.fg)
        }
    }

    /// The card's own body (its plan, needs, clips, people to pick) and, for an answer that takes his words, their field.
    @ViewBuilder private func askExtras(ask: ThreadAsk, check: Check, look: AskLook?) -> some View {
        if let look {
            look.body { party in
                guard let request = check.answer(naming: .person(party.ref)) else { return }
                tapped = request.options.first
                Task { await life.answer(request) }
            }
        }

        // His words for an answer that takes a note, sent by the field's own Send.
        if let wordsOption = (look ?? AskLook(check: check)).answers.first(where: { $0.takes == .note }) {
            Field(
                prompt: "Your words", text: $words,
                send: { if !words.trimmingCharacters(in: .whitespaces).isEmpty { answer(wordsOption.id, ask: ask) } }
            )
            .appears(Motion.fade)
        }
    }

    /// Strips any leading line of `check.context` that merely repeats `title` or `question`.
    private func deduplicatedContext(of check: Check, excluding: [String]) -> String? {
        guard let raw = check.context?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return nil
        }
        let normalizedExcluded = Set(
            excluding
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
                .filter { !$0.isEmpty }
        )
        let paragraphs = raw.components(separatedBy: "\n\n").filter { block in
            let clean = block.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return !clean.isEmpty && !normalizedExcluded.contains(clean)
        }
        return paragraphs.joined(separator: "\n\n").nilIfEmpty
    }

    // MARK: Actions & Helpers

    /// The people he may name instead of Life's guess, and Back to its answers.
    private func naming(_ check: Check) -> some View {
        let (suggested, others, newName) = life.namingPeople(for: check)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Button("Back") {
                tapped = nil
                Motion.animate { life.naming = nil }
            }
            .buttonStyle(.pill(.quiet, size: .row))
            PersonPickList(
                suggested: suggested, others: others, newName: newName,
                pick: { party in
                    Task { await life.answerNaming(check, check.answer(naming: .person(party.ref)), who: party.name) }
                },
                create: { name in Task { await life.answerNaming(check, check.answer(naming: .name(name)), who: name) }
                }
            )
        }
        .appears(Motion.fade)
    }

    /// His tap on the answer `id`: Later, the contacts card's guess, else the option with his words when it takes them.
    private func answer(_ id: String, ask: ThreadAsk) {
        guard let check = ask.check ?? keptCheck else { return }
        if id == AnswerPills.later { return later(ask, until: nil) }
        if id == AskActionsSection.guess {
            guard let guess = AskLook(check: check).guess, let request = check.answer(naming: .person(guess.ref))
            else { return }
            tapped = request.options.first
            Task { await life.answer(request) }
            return
        }
        guard let option = check.options.first(where: { $0.id == id }) else { return }
        // "Someone else…" opens the people to pick; the Ask Life field searches them, and its Send names who it is.
        if option.takes == .personOrName {
            tapped = option.id
            Motion.animate { life.startNaming(check) }
            return
        }
        tapped = option.id
        Task {
            await life.answer(
                AnswerRequest(
                    ref: ask.ref,
                    options: [option.id],
                    note: option.takes == .note ? words : nil
                )
            )
        }
    }

    /// His Later until `until` (none: Life picks); the ask stays open on its new state with Undo, never closed under him.
    private func later(_ ask: ThreadAsk, until: Date?) {
        tapped = AnswerPills.later
        Task { await life.later(ask.ref, until: until) }
    }

    private func undoTapped(_ ask: ThreadAsk) {
        if ask.undoLine?.isEmpty == false, !isConfirmingUndo {
            isConfirmingUndo = true
        } else {
            isConfirmingUndo = false
            tapped = nil
            Task { await life.undo(ask.ref) }
        }
    }

    private func outcome(of ask: ThreadAsk) -> AnswerOutcome? {
        AnswerOutcome.of(
            life.state(of: .answer(ref: ask.ref)), option: keptCheck?.options.first { $0.id == tapped },
            needs: keptCheck?.needs)
    }

    private func itemState(of ask: ThreadAsk, outcome: AnswerOutcome?) -> ItemState {
        switch outcome?.state {
        case .looking: return .looking
        case .settled: return .settled
        case .running: return .underWay(progress: 0, estimate: outcome?.line)
        case .waitingOnSomeone: return .waitingOnSomeone
        case nil: break
        }
        if life.isQueued(ask.ref) { return .queued }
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
    /// Never duplicates `check.question` under the title.
    private func stateBadgeLine(of ask: ThreadAsk, look: AskLook?, outcome: AnswerOutcome?) -> String? {
        if life.isQueued(ask.ref) { return UICopy.queued }
        // A look that keeps the card open says what it saw; otherwise, after his tap, only the answer's own pill moves.
        if let outcome, outcome.state == .looking || outcome.state == .waitingOnSomeone { return outcome.line }
        if tapped != nil, tapped != AnswerPills.later { return nil }
        if let outcome { return outcome.line }
        let recipient = ask.check?.draft?.to ?? keptTo
        return switch ask.state {
        case .needsYou, .unknown: nil
        case .later:
            ask.later.map { "Back \($0.relativeDay(now: life.now(), withTime: true))" } ?? UICopy.later
        case .waitingOnSomeone: waitingLine(ask: ask, look: look)
        case .settled: ask.closed?.sent == nil ? "Done" : recipient.map { "Sent to \($0)" } ?? "Sent"
        case .outdated: ask.closed?.withdrawn?.why ?? "Out of date"
        case .underWay: "Under way"
        }
    }

    private func waitingLine(ask: ThreadAsk, look: AskLook?) -> String {
        let on = look?.face.flatMap { face in if case .party(let party) = face { party.name } else { nil } }
        let day = ask.at.map { $0.relativeDay(now: life.now()) }
        return [on.map { "Waiting on \($0)" } ?? "Waiting for a reply", day]
            .compactMap(\.self).joined(separator: " · ")
    }

    private func hasRating(_ ask: ThreadAsk) -> Bool {
        guard !isRatingClosed else { return false }
        if rated != nil { return true }
        guard ask.closed?.rate != nil, ask.closed?.rate?.mark == nil else { return false }
        return life.isRatingOffered(on: ask.ref)
    }
}
