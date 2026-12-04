import LifeConnector
import SwiftUI
import UIKit

/// What opens inside the full-screen Ask view (`OutsideThread.ask`).
struct AskPresentation: Identifiable {
    enum Kind {
        case ref(String)
        case notification(pushId: String, kept: String?, origin: String?)
        case voices(selectedRef: String?)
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
    @State private var tapped: String?
    /// "Pick a time…" on Later: the date picker in place under the answers, and the time he is picking.
    @State private var isPickingLater = false
    @State private var laterPick = Date()
    @State private var rated: Reaction?
    @State private var isRatingClosed = false
    @State private var usedEdits: Set<String> = []
    @State private var earlierDraft: String?
    @State private var editing: String?
    @State private var keptCheck: Check?
    @State private var keptTo: String?
    /// "Change something…": the field open on the card, his words in it, and his change on its way (until Life's card
    /// carries it as `revision`).
    @State private var isAskingChange = false
    @State private var changeWords = ""
    @State private var sentChange: (words: String, isRedoing: Bool)?
    // ponytail: preview build only, so he can compare the two looks before Life takes `revise`; drop both at merge.
    private static let isChangePreview = true
    @AppStorage("changeLook") private var changeLook = "A"

    private var isEditingThisDraft: Bool {
        guard let ref = ask?.ref ?? activeRef else { return false }
        return life.draftEdit?.ref == ref
    }

    private var activeRef: String? {
        if let resolvedRef { return resolvedRef }
        if case .ref(let ref) = presentation.kind { return ref }
        return nil
    }

    /// Follows any `closed.withdrawn.replacedBy` chain (hand-edit or redraft) to the latest live card.
    private var latestReplacementRef: String? {
        guard var current = activeRef else { return nil }
        var seen: Set<String> = [current]
        while let next = life.ask(current)?.closed?.withdrawn?.replacedBy, !seen.contains(next),
            life.ask(next) != nil
        {
            seen.insert(next)
            current = next
        }
        return current == activeRef ? nil : current
    }

    private var ask: ThreadAsk? {
        let ref = latestReplacementRef ?? activeRef
        return ref.flatMap { life.ask($0) }
    }

    private var topRightMeta: String? {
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
        case .ref, .notification:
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
                    closeOverlay()
                }
                .onChange(of: latestReplacementRef, initial: true) { _, next in
                    guard let next else { return }
                    if let previous = keptCheck?.draft?.text,
                        let incoming = life.ask(next)?.check?.draft?.text,
                        previous != incoming
                    {
                        Motion.animate { earlierDraft = previous }
                    }
                    tapped = nil
                    resolvedRef = next
                    life.openedAskRef = next
                }
                .onChange(of: ask.map(hasRating) ?? false, initial: true) { _, showing in
                    guard showing, let ref = ask?.ref else { return }
                    let defaults = UserDefaults.standard
                    defaults.set(life.now().formatted(.iso8601.year().month().day()), forKey: "ratingDay")
                    defaults.set(ref, forKey: "ratingRef")
                }
                .task(id: presentation.id) {
                    await resolveIfNeeded()
                }
        }
    }

    /// True only when the user's tapped action genuinely completed (for outgoing sends, requires confirmed `.sent`
    /// proof so a draft edit or undo sharing `ActionKey.answer(ref:)` can never flash `✓ Sent`).
    private func isActionConfirmed(_ action: ActionState<ActionProof>, isSend: Bool) -> Bool {
        if isSend {
            return DraftDelivery(action) == .sent
        }
        return action.isDone(isSend: false)
    }

    /// Non-nil once the user's answer or outgoing send is confirmed done: drives the 1-second settle -> auto-return.
    private var autoReturnToken: String? {
        guard let ask, let tapped, !isConfirmingUndo, !isEditingThisDraft else { return nil }
        let check = ask.check ?? keptCheck
        let isSend = check?.options.first { $0.id == tapped }?.outgoing == true
        let action = life.state(of: .answer(ref: ask.ref))
        guard isActionConfirmed(action, isSend: isSend) else { return nil }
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
            resolvedRef = ref
            life.openedAskRef = ref
        case .notification(let pushId, let kept, let origin):
            if let cached = life.cachedNotifiedAsk(pushId: pushId, kept: kept, origin: origin) {
                resolvedRef = cached.ref
                life.openedAskRef = cached.ref
            } else {
                isLoading = true
            }
        case .voices:
            break
        }
    }

    private func resolveIfNeeded() async {
        switch presentation.kind {
        case .ref(let ref):
            resolvedRef = ref
            life.openedAskRef = ref
            if life.ask(ref) == nil {
                isLoading = true
                await life.refreshItems()
                isLoading = false
                if life.ask(ref) == nil { isNotFound = true }
            }
        case .notification(let pushId, let kept, let origin):
            isLoading = resolvedRef == nil
            if let ref = await life.resolveNotifiedAsk(pushId: pushId, kept: kept, origin: origin) {
                resolvedRef = ref
                life.openedAskRef = ref
                isNotFound = false
            } else if resolvedRef == nil {
                isNotFound = true
            }
            isLoading = false
        case .voices:
            break
        }
    }

    private func resignKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    // MARK: Editorial Content

    @ViewBuilder private func askBody(_ ask: ThreadAsk) -> some View {
        let check = ask.check
        let look = check.map(AskLook.init)
        let title = look?.title(fallback: ask.title) ?? ask.title
        let state = itemState(of: ask)
        let key = LifeStore.ActionKey.answer(ref: ask.ref)
        let action = life.state(of: key)

        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            editorialHeader(ask: ask, check: check, look: look, title: title, state: state)

            // What and why first: a draft's reason sits under its title, then the chat, all one scroll.
            if let check, check.draft != nil,
                let why = check.context?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            {
                MarkdownView(text: why, paragraph: .body15, tone: Palette.muted)
            }

            if let earlierDraft, ask.isAnswerable {
                EarlierDraftRow(words: earlierDraft, face: look?.face, icon: .bubble)
            }

            if let check, check.draft != nil {
                draftContent(ask: ask, check: check, action: action)
                if ask.isAnswerable, !life.isQueued(ask.ref) {
                    askExtras(ask: ask, check: check, look: look)
                }
            } else if let check, ask.isAnswerable, !life.isQueued(ask.ref) {
                nonDraftLead(check: check, title: title)
                askExtras(ask: ask, check: check, look: look)
            } else if !ask.question.isEmpty, ask.question != title {
                Text(ask.question)
                    .font(.threadBody)
                    .foregroundStyle(Palette.fg)
                    .textSelection(.enabled)
            }

            let tappedIsSend = (check ?? keptCheck)?.options.first { $0.id == tapped }?.outgoing == true
            let isConfirmed = tapped != nil && isActionConfirmed(action, isSend: tappedIsSend)

            if !isConfirmed, case .failed(let failure, _) = action,
                let why = reason(of: failure, channel: check?.draft?.channel ?? keptCheck?.draft?.channel)
            {
                Text(why)
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(AID.askFailure(ask.ref))
            }

            // Option A: primary Ask actions sit inline right beneath the draft / card, above the persistent AskField.
            inlineActions(ask: ask, action: action)

            if isConfirmingUndo || (action.isRunning && ask.undoLine != nil) {
                SentLine(
                    phase: action.isRunning ? .undoing : .confirming(ask.undoLine ?? ""),
                    undo: { undoTapped(ask) },
                    keep: { isConfirmingUndo = false },
                    undoID: AID.askUndo(ask.ref)
                )
                .appears(Motion.fade)
            } else if ask.undoLine != nil || ask.state == .later, !action.isRunning {
                Button("Undo") { undoTapped(ask) }
                    .buttonStyle(.pill(.quiet, size: .compact))
                    .accessibilityIdentifier(AID.askUndo(ask.ref))
            }

            if hasRating(ask) {
                RatingRow(
                    picked: rated,
                    pick: { reaction in
                        Task {
                            await life.answer(.rating(ask.ref, RatingMark.of(reaction)))
                            if case .succeeded = life.state(of: key) {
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
        .onChange(of: ask.check?.draft?.text) { old, new in
            if let old, new != nil, old != new { Motion.animate { earlierDraft = old } }
        }
        .onChange(of: ask.check?.ref, initial: true) {
            if let check = ask.check { keptCheck = check }
            if let to = ask.check?.draft?.to { keptTo = to }
        }
        .motion(Motion.standard, value: ask.state)
        .motion(Motion.standard, value: action.isRunning)
    }

    @ViewBuilder private func editorialHeader(
        ask: ThreadAsk, check: Check?, look: AskLook?, title: String, state: ItemState
    ) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            // Easy one-tap jump from any Ask into its full-screen Matter view.
            if let matterId = check?.matterID ?? keptCheck?.matterID {
                let matterName = check?.matter?.name ?? keptCheck?.matter?.name ?? "Matter"
                MatterBreadcrumbLink(title: matterName) { zoomID in
                    door?.open(.matter(MatterPresentation(matterId: matterId, title: matterName, sourceID: zoomID)))
                }
            }

            // Only show a real person's face or network mark when meaningful (never a generic icon disc).
            if check?.draft == nil {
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

            if let badge = stateBadgeLine(of: ask, look: look, state: state) {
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

    @ViewBuilder private func draftContent(
        ask: ThreadAsk, check: Check, action: ActionState<ActionProof>
    ) -> some View {
        let delivery: DraftDelivery = ask.closed?.sent != nil ? .sent : DraftDelivery(action)
        let change = change(of: check)
        if Self.isChangePreview, ask.isAnswerable {
            Picker("Look", selection: $changeLook) {
                Text("Look A").tag("A")
                Text("Look B").tag("B")
            }
            .pickerStyle(.segmented)
        }
        if let change, changeLook == "A" {
            changeAbove(change)
        }
        if let draft = DraftBlock(
            check: check,
            delivery: delivery,
            isBoxed: false
        ) {
            draft
        }
        if let change, changeLook == "B" {
            changeBelow(change)
        }

        let isOpen = ask.isAnswerable && !life.isQueued(ask.ref) && !isEditingThisDraft && !action.isRunning
        let canEdit = isOpen && check.canHandEdit && change?.state != .redoing
        let canChange = isOpen && check.canRevise && change?.state != .redoing && !isAskingChange
        if canEdit || canChange {
            HStack(spacing: Metrics.Spacing.s) {
                if canChange {
                    QuietChip("Change something…", isMuted: true) { isAskingChange = true }
                }
                if canEdit, let text = check.draft?.text {
                    let title = AskLook(check: check).title(fallback: ask.title)
                    QuietChip("Edit", symbol: "pencil", isMuted: true) {
                        tapped = nil
                        life.beginDraftEdit(ref: ask.ref, title: title, matter: check.conversationMatter, text: text)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
        if isAskingChange, isOpen {
            VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
                DictationField(
                    prompt: "What should change?", text: $changeWords, axis: .vertical,
                    send: { sendChange(ask) })
                Button("Cancel") { (isAskingChange, changeWords) = (false, "") }
                    .buttonStyle(.pill(.quiet, size: .compact))
            }
        }

        let availableEdits = (check.edits ?? []).filter {
            !usedEdits.contains($0) || ($0 == editing && life.thread.isWorking)
        }
        if ask.isAnswerable, !life.isQueued(ask.ref), !isEditingThisDraft, !availableEdits.isEmpty {
            EditChips(edits: availableEdits, busy: life.thread.isWorking ? editing : nil) { label in
                editing = label
                usedEdits.insert(label)
                _ = life.thread.ask(
                    label, screen: MainSessionScreen(open: ask.ref, tab: "thread"), tap: true,
                    matter: check.conversationMatter)
            }
        }
    }

    private enum ChangeState { case redoing, notChanged, changed }

    /// His change to this card's draft and where it stands: Life's word first, else his own still on its way.
    private func change(of check: Check) -> (words: String, state: ChangeState)? {
        if let revised = check.revised { return (revised.words, .changed) }
        if let sentChange { return (sentChange.words, sentChange.isRedoing ? .redoing : .notChanged) }
        if let revision = check.revision { return (revision.words, revision.state == .notChanged ? .notChanged : .redoing) }
        return nil
    }

    private func changeLine(_ state: ChangeState) -> String {
        switch state {
        case .redoing: "Redoing…"
        case .notChanged: "Not changed"
        case .changed: "Changed"
        }
    }

    @ViewBuilder private func changeMark(_ state: ChangeState) -> some View {
        switch state {
        case .redoing: Spinner(size: .small)
        case .notChanged: EmptyView()
        case .changed: Glyph(.tick, size: 13)
        }
    }

    /// Look A: his words over the draft, with where they stand.
    private func changeAbove(_ change: (words: String, state: ChangeState)) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.xs) {
                changeMark(change.state)
                Text(changeLine(change.state)).font(.line)
            }
            .foregroundStyle(Palette.muted)
            Text("“\(change.words)”")
                .font(.threadBody)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Look B: a short exchange under the draft, his words then Life's.
    private func changeBelow(_ change: (words: String, state: ChangeState)) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ThreadTurnQuestion(words: change.words)
            HStack(spacing: Metrics.Spacing.xs) {
                changeMark(change.state)
                Text(change.state == .notChanged ? "Not changed. This draft stays." : changeLine(change.state))
                    .font(.line)
            }
            .foregroundStyle(Palette.muted)
        }
    }

    private func sendChange(_ ask: ThreadAsk) {
        let words = changeWords.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        (changeWords, isAskingChange, sentChange) = ("", false, (words, true))
        if Self.isChangePreview {
            Task {
                try? await Task.sleep(for: .seconds(20))
                sentChange?.isRedoing = false
            }
            return
        }
        Task {
            await life.answer(.revising(ask.ref, words))
            sentChange = nil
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
            MarkdownView(text: contextText, paragraph: .body15, tone: Palette.muted)
        }
    }

    /// Interactive body parts (`plan`, `needs`, `clips`, `takes == .person`, `wordsOption`) rendered for both
    /// draft and non-draft asks when present.
    @ViewBuilder private func askExtras(ask: ThreadAsk, check: Check, look: AskLook?) -> some View {
        let key = LifeStore.ActionKey.answer(ref: ask.ref)
        let action = life.state(of: key)
        let options = answers(of: check)
        let wordsOption = options.first { $0.takes == .note || $0.takes == .personOrName }

        if let look {
            look.body { party in
                guard let request = check.answer(naming: .person(party.ref)) else { return }
                tapped = request.options.first
                Task { await life.answer(request) }
            }
        }

        if let wordsOption {
            let isFailed = { if case .failed = action { true } else { false } }()
            let fallback = look?.label(wordsOption) ?? wordsOption.label
            let label = isFailed && wordsOption.id == tapped ? "Not sent" : fallback
            HStack(spacing: Metrics.Spacing.s) {
                Field(prompt: "Your words", text: $words)
                    .onSubmit {
                        if !words.isEmpty { answerLabel(label, ask: ask, check: check) }
                    }
                    .submitLabel(.done)
                Button("Save") {
                    if !words.isEmpty { answerLabel(label, ask: ask, check: check) }
                }
                .buttonStyle(.pill(.filled, size: .compact))
                .disabled(words.trimmingCharacters(in: .whitespaces).isEmpty)
            }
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

    // MARK: Inline Actions (Option A)

    @ViewBuilder private func inlineActions(ask: ThreadAsk, action: ActionState<ActionProof>) -> some View {
        let check = ask.check ?? keptCheck
        let tappedOption = check?.options.first { $0.id == tapped }
        let isSend = tappedOption?.outgoing == true
        let isConfirmed = tapped != nil && isActionConfirmed(action, isSend: isSend)

        if let check, (ask.isAnswerable || isConfirmed), !life.isQueued(ask.ref), !isEditingThisDraft {
            let look = AskLook(check: check)
            let options = answers(of: check)
            let failure: ActionFailure? = { if case .failed(let f, _) = action { f } else { nil } }()
            let isUncertain = failure?.mayHaveHappened == true
            let shown: (Check.Option) -> String = { option in
                guard !isConfirmed, failure != nil, option.id == tapped else { return look.label(option) }
                return isUncertain ? "May have gone" : "Not sent"
            }
            let byLabel = Dictionary(options.map { (shown($0), $0) }, uniquingKeysWith: { first, _ in first })
            let guess = check.group == .contactsCard ? check.likelyPeople.first : nil
            let pick = check.recommended ?? (options.count > 1 ? options.first?.id : nil)
            let recommended = guess != nil ? "Yes" : options.first { $0.id == pick }.map(shown)
            let allAnswers = (guess != nil ? ["Yes"] : []) + options.map(shown)
            let busyOptionLabel =
                !action.isRunning
                ? nil
                : tapped == Self.later
                    ? UICopy.later : tapped.flatMap { id in options.first { $0.id == id }.map(shown) }
            let handedPassed = action.steps.contains { $0.id == "handed" && $0.passedAt != nil }
            let liveBusyLabel: String? =
                isSend && action.isRunning ? (handedPassed ? "Confirming…" : UICopy.sending) : nil
            let confirmedPill: (answer: String, label: String)? =
                isConfirmed
                ? tapped.flatMap { id in options.first { $0.id == id }.map(shown) }.map {
                    (answer: $0, label: isSend ? "Sent" : "Done")
                }
                : nil
            let blockedLabels: [String] =
                if !isConfirmed, let failure, !failure.canTryAgain, let tapped,
                    let blockedOpt = options.first(where: { $0.id == tapped })
                {
                    [shown(blockedOpt)]
                } else {
                    []
                }
            // Never allow accidental double-send or retry when Life disallows retrying (`mayHaveHappened` or `retry == .no`).
            let disabledSet = Set(
                options.filter { ($0.takes == .note || $0.takes == .personOrName) && words.isEmpty }.map(shown)
                    + blockedLabels
                    // While his change is redone, Send waits.
                    + (change(of: check)?.state == .redoing ? options.filter { $0.outgoing == true }.map(shown) : [])
            )

            AnswerPills(
                answers: allAnswers,
                recommended: recommended,
                sends: check.options.first { $0.outgoing == true }.map { look.label($0) },
                isOneRow: look.isYesNo,
                busy: busyOptionLabel,
                busyLabel: liveBusyLabel,
                confirmed: confirmedPill,
                disabled: disabledSet,
                identify: { byLabel[$0].map { AID.askAnswer(ask.ref, $0.id) } },
                say: { label in answerLabel(label, ask: ask, check: check) },
                laterChoices: LaterChoice.choices(
                    now: life.now(), calendar: .current, isOnMatter: check.matter != nil),
                pickLater: { choice in
                    if let choice {
                        later(ask, until: choice.until)
                    } else {
                        laterPick = life.now().addingTimeInterval(3600)
                        isPickingLater = true
                    }
                }
            )
            .padding(.top, Metrics.Spacing.s)
            if isPickingLater {
                HStack(spacing: Metrics.Spacing.s) {
                    DatePicker(UICopy.pickTime, selection: $laterPick, in: life.now()...)
                        .labelsHidden()
                    Button(UICopy.later) {
                        isPickingLater = false
                        later(ask, until: laterPick)
                    }
                    .buttonStyle(.pill(.filled, size: .compact))
                }
                .appears(Motion.fade)
            }
        }
    }

    // MARK: Actions & Helpers

    private func answers(of check: Check) -> [Check.Option] {
        check.options.filter {
            $0.icon != .later && $0.id != "not-now" && $0.takes != .person && AskLook(check: check).shows($0)
        }
    }

    private func answerLabel(_ label: String, ask: ThreadAsk, check: Check) {
        let look = AskLook(check: check)
        let key = LifeStore.ActionKey.answer(ref: ask.ref)
        let isFailed = { if case .failed = life.state(of: key) { true } else { false } }()
        let options = answers(of: check)
        let shown: (Check.Option) -> String = { option in
            isFailed && option.id == tapped ? "Not sent" : look.label(option)
        }
        let byLabel = Dictionary(options.map { (shown($0), $0) }, uniquingKeysWith: { first, _ in first })
        let guess = check.group == .contactsCard ? check.likelyPeople.first : nil

        if label == UICopy.later {
            later(ask, until: nil)
        } else if label == "Yes", let guess, let request = check.answer(naming: .person(guess.ref)) {
            tapped = request.options.first
            Task { await life.answer(request) }
        } else if let option = byLabel[label] {
            tapped = option.id
            Task {
                await life.answer(
                    AnswerRequest(
                        ref: ask.ref,
                        options: [option.id],
                        note: option.takes == .note ? words : nil,
                        name: option.takes == .personOrName ? words : nil
                    )
                )
            }
        }
    }

    /// The id `tapped` holds while his Later is recorded: its pill spins, then the ask says when it is back.
    private static let later = "later"

    /// His Later until `until` (none: Life picks); the ask stays open on its new state with Undo, never closed under him.
    private func later(_ ask: ThreadAsk, until: Date?) {
        tapped = Self.later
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

    private func reason(of failure: ActionFailure, channel: String?) -> String? {
        if let by = failure.wrote?.by { return "\(by) wrote since." }
        let raw = failure.reason.trimmingCharacters(in: .whitespacesAndNewlines)
        let target = channel.flatMap { $0.isEmpty ? nil : $0 } ?? "the chat"
        if failure.mayHaveHappened {
            let lower = raw.lowercased()
            if lower.contains("check ") { return raw }
            if raw.isEmpty || lower == "it may have gone." || lower == "may have gone." {
                return "Life isn't sure if this sent. Check \(target) before sending again."
            }
            return "\(raw) Check \(target) before sending again."
        }
        let lower = raw.lowercased()
        if lower.hasPrefix("not sent:") {
            let detail = raw.dropFirst("not sent:".count).trimmingCharacters(in: .whitespacesAndNewlines)
            if !detail.isEmpty { return "Not sent: \(detail)" }
            return "It did not go. Nothing was sent."
        }
        if lower == "not sent" || lower == "not sent." {
            return "It did not go. Nothing was sent."
        }
        return raw.isEmpty ? "It did not go. Nothing was sent." : raw
    }

    private func outcome(of ask: ThreadAsk) -> (state: ItemState, line: String)? {
        let action = life.state(of: .answer(ref: ask.ref))
        let option = keptCheck?.options.first { $0.id == tapped }
        if action.isRunning, option?.looks == true { return (.looking, "Looking in your bank…") }
        guard case .succeeded(.answered(let result), _) = action else { return nil }
        let need = { (kind: Check.Need.Kind) in keptCheck?.needs?.first { $0.kind == kind }?.line }
        if result.changed?.added?.error == nil, result.changed?.added != nil {
            return (.settled, ["In your calendar", need(.event)].compactMap(\.self).joined(separator: " · "))
        }
        if result.changed?.ran?.error == nil, result.changed?.ran != nil {
            let line = need(.apify).map { "Running · \($0)" } ?? "Running"
            return (.underWay(progress: 0.1, estimate: line), line)
        }
        switch result.doneSeen?.state {
        case .looking: return (.looking, result.doneSeen?.line ?? "Looking…")
        case .seen: return (.settled, result.doneSeen?.line ?? "Seen")
        case .notFound: return (.waitingOnSomeone, result.doneSeen?.line ?? "Not seen yet. I look again")
        default: return nil
        }
    }

    private func itemState(of ask: ThreadAsk) -> ItemState {
        if let outcome = outcome(of: ask) { return outcome.state }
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
    private func stateBadgeLine(of ask: ThreadAsk, look: AskLook?, state: ItemState) -> String? {
        if let outcome = outcome(of: ask) { return outcome.line }
        if life.isQueued(ask.ref) { return UICopy.queued }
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
        let today = life.now().formatted(.iso8601.year().month().day())
        let key = "ratingDay", refKey = "ratingRef"
        let defaults = UserDefaults.standard
        if defaults.string(forKey: key) == today { return defaults.string(forKey: refKey) == ask.ref }
        return true
    }
}
