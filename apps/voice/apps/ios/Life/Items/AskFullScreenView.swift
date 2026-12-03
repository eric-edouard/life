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
    /// Non-nil when opened from a chat link (enables native `.navigationTransition(.zoom)`).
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

/// Full-screen Ask view: renders every Ask kind cleanly outside the chat thread, with Draft Messages given a spacious
/// focused layout and floating bottom action bar. Never auto-opens the keyboard on appear.
struct AskFullScreenView: View {
    let presentation: AskPresentation
    @Environment(LifeStore.self) private var life
    @Environment(\.zoomNamespace) private var zoomNamespace
    @Environment(\.dismiss) private var dismiss

    @State private var resolvedRef: String?
    @State private var isLoading = false
    @State private var isNotFound = false

    @State private var words = ""
    @State private var isConfirmingUndo = false
    @State private var tapped: String?
    @State private var rated: Reaction?
    @State private var isRatingClosed = false
    @State private var usedEdits: Set<String> = []
    @State private var earlierDraft: String?
    @State private var editing: String?
    @State private var keptCheck: Check?
    @State private var keptIcon: Glyph.Mark?
    @State private var keptTo: String?

    private var activeRef: String? {
        if let resolvedRef { return resolvedRef }
        if case .ref(let ref) = presentation.kind { return ref }
        return nil
    }

    private var ask: ThreadAsk? {
        activeRef.flatMap { life.ask($0) }
    }

    var body: some View {
        switch presentation.kind {
        case .voices(let selectedRef):
            ZoomPageShell(sourceID: presentation.sourceID, namespace: zoomNamespace, title: "Voices") {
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
                }
                .task(id: presentation.id) {
                    await resolveIfNeeded()
                }
        }
    }

    private var askShell: some View {
        ZoomPageShell(
            sourceID: presentation.sourceID,
            namespace: zoomNamespace,
            title: ask?.check?.draft != nil ? "Draft" : nil,
            bottomBar: { floatingActions }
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
                    Button("Back to chat") { dismiss() }
                        .buttonStyle(.pill(.quiet))
                }
                .padding(.top, Metrics.Spacing.xl)
            } else {
                VStack(spacing: Metrics.Spacing.m) {
                    Spinner()
                    Text("Opening…")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, Metrics.Spacing.xxl)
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

    // MARK: Content

    @ViewBuilder private func askBody(_ ask: ThreadAsk) -> some View {
        let check = ask.check
        let look = check.map(AskLook.init)
        let title = look?.title(fallback: ask.title) ?? ask.title
        let state = itemState(of: ask)
        let line = statusLine(of: ask, look: look)
        let key = LifeStore.ActionKey.answer(ref: ask.ref)
        let action = life.state(of: key)

        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if check?.draft != nil {
                draftHeader(title: title, line: line, state: state)
            } else {
                standardHeader(ask: ask, look: look, title: title, line: line, state: state)
            }

            if let earlierDraft, ask.isAnswerable {
                EarlierDraftRow(words: earlierDraft, face: face(of: ask, look: look), icon: icon(of: ask))
            }

            if let check, check.draft != nil {
                draftContent(ask: ask, check: check)
            } else if let check, ask.isAnswerable, !life.isQueued(ask.ref) {
                nonDraftContent(ask: ask, check: check, look: look)
            } else if !ask.question.isEmpty {
                Text(ask.question)
                    .font(.threadBody)
                    .foregroundStyle(Palette.muted)
            }

            if case .failed(let failure, _) = action, let why = reason(of: failure) {
                Text(why)
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(AID.askFailure(ask.ref))
            }

            if isConfirmingUndo || (action.isRunning && ask.undoLine != nil) {
                SentLine(
                    phase: action.isRunning ? .undoing : .confirming(ask.undoLine ?? ""),
                    undo: { undoTapped(ask) },
                    keep: { isConfirmingUndo = false },
                    undoID: AID.askUndo(ask.ref)
                )
                .appears(Motion.fade)
            } else if ask.undoLine != nil, !action.isRunning {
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
        .onChange(of: ask.check?.draft?.text) { old, new in
            if let old, new != nil, old != new { Motion.animate { earlierDraft = old } }
        }
        .onChange(of: ask.check?.ref, initial: true) {
            if let check = ask.check { keptCheck = check }
            if let to = ask.check?.draft?.to { keptTo = to }
            let computed = icon(of: ask)
            if ask.check != nil, computed != .doc { keptIcon = computed }
        }
        .motion(Motion.standard, value: ask.state)
        .motion(Motion.standard, value: action.isRunning)
    }

    private func draftHeader(title: String, line: String?, state: ItemState) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(title)
                .font(.header)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
            if let line, !line.isEmpty {
                statusSubtitle(line: line, state: state)
            }
        }
    }

    private func standardHeader(
        ask: ThreadAsk, look: AskLook?, title: String, line: String?, state: ItemState
    ) -> some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            ItemDisc(face: face(of: ask, look: look), icon: icon(of: ask), isExpanded: true)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(title)
                    .font(.header)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                if let line, !line.isEmpty {
                    statusSubtitle(line: line, state: state)
                }
            }
            Spacer(minLength: 0)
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

    @ViewBuilder private func draftContent(ask: ThreadAsk, check: Check) -> some View {
        let whyText = why(check)
        if let draft = DraftBlock(
            check: check,
            delivery: ask.closed?.sent != nil ? .sent : .notSent,
            isBoxed: false,
            why: whyText,
            maxChatHeight: 420
        ) {
            draft
        }
        let availableEdits = (check.edits ?? []).filter {
            !usedEdits.contains($0) || ($0 == editing && life.thread.isWorking)
        }
        if ask.isAnswerable, !life.isQueued(ask.ref), !availableEdits.isEmpty {
            EditChips(edits: availableEdits, busy: life.thread.isWorking ? editing : nil) { label in
                editing = label
                usedEdits.insert(label)
                _ = life.thread.ask(label, screen: MainSessionScreen(open: ask.ref, tab: "thread"), tap: true)
            }
        }
    }

    @ViewBuilder private func nonDraftContent(ask: ThreadAsk, check: Check, look: AskLook?) -> some View {
        let key = LifeStore.ActionKey.answer(ref: ask.ref)
        let action = life.state(of: key)
        let options = answers(of: check)
        let wordsOption = options.first { $0.takes == .note || $0.takes == .personOrName }

        if let whyText = why(check) {
            MarkdownView(text: whyText, paragraph: .body15)
                .foregroundStyle(Palette.muted)
        }
        if let look {
            look.body { party in
                guard let request = check.answer(naming: .person(party.ref)) else { return }
                tapped = request.options.first
                Task { await life.answer(request) }
            }
        }
        if let wordsOption {
            let isFailed = { if case .failed = action { true } else { false } }()
            let label = isFailed && wordsOption.id == tapped ? "Not sent" : (look?.label(wordsOption) ?? wordsOption.label)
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

    // MARK: Floating Bottom Actions

    @ViewBuilder private var floatingActions: some View {
        if let ask, let check = ask.check, ask.isAnswerable, !life.isQueued(ask.ref) {
            let key = LifeStore.ActionKey.answer(ref: ask.ref)
            let action = life.state(of: key)
            let look = AskLook(check: check)
            let options = answers(of: check)
            let isFailed = { if case .failed = action { true } else { false } }()
            let shown: (Check.Option) -> String = { option in
                isFailed && option.id == tapped ? "Not sent" : look.label(option)
            }
            let byLabel = Dictionary(options.map { (shown($0), $0) }, uniquingKeysWith: { first, _ in first })
            let guess = check.group == .contactsCard ? check.likelyPeople.first : nil
            let pick = check.recommended ?? (options.count > 1 ? options.first?.id : nil)
            let recommended = guess != nil ? "Yes" : options.first { $0.id == pick }.map(shown)
            let allAnswers = (guess != nil ? ["Yes"] : []) + options.map(shown)
            let title = look.title(fallback: ask.title)
            let tell = AnswerPills.Tell(
                phase: life.telling?.ref == ask.ref ? .armed : .idle,
                id: AID.askTell(ask.ref)
            ) {
                life.telling = .init(ref: ask.ref, title: title)
                dismiss()
            }

            AnswerPills(
                answers: allAnswers,
                recommended: recommended,
                sends: check.options.first { $0.outgoing == true }.map { look.label($0) },
                isOneRow: look.isYesNo,
                busy: action.isRunning ? tapped.flatMap { id in options.first { $0.id == id }.map(shown) } : nil,
                disabled: Set(
                    options.filter { ($0.takes == .note || $0.takes == .personOrName) && words.isEmpty }.map(shown)
                ),
                identify: { byLabel[$0].map { AID.askAnswer(ask.ref, $0.id) } },
                say: { label in answerLabel(label, ask: ask, check: check) },
                tell: tell
            )
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.m)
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
            tapped = nil
            Task {
                await life.later(ask.ref)
                dismiss()
            }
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

    private func undoTapped(_ ask: ThreadAsk) {
        if ask.undoLine?.isEmpty == false, !isConfirmingUndo {
            isConfirmingUndo = true
        } else {
            isConfirmingUndo = false
            Task { await life.undo(ask.ref) }
        }
    }

    private func why(_ check: Check) -> String? {
        [check.group == .yourMove ? check.question.nilIfEmpty : nil, check.context]
            .compactMap(\.self)
            .joined(separator: "\n\n")
            .nilIfEmpty
    }

    private func reason(of failure: ActionFailure) -> String? {
        if let by = failure.wrote?.by { return "\(by) wrote since." }
        return failure.reason.lowercased().hasPrefix("not sent") ? "It did not go. Nothing was sent." : failure.reason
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

    private func statusLine(of ask: ThreadAsk, look: AskLook?) -> String? {
        if let outcome = outcome(of: ask) { return outcome.line }
        if life.isQueued(ask.ref) { return UICopy.queued }
        let recipient = ask.check?.draft?.to ?? keptTo
        return switch ask.state {
        case .needsYou, .unknown:
            [look?.line, ask.check?.deadline.map { when($0) }].compactMap(\.self).joined(separator: " · ").nilIfEmpty
        case .later: ask.later.map { "\(UICopy.later) · \(when($0, withTime: true))" } ?? UICopy.later
        case .waitingOnSomeone:
            waitingLine(ask: ask, look: look)
        case .settled: ask.closed?.sent == nil ? "Done" : recipient.map { "Sent to \($0)" } ?? "Sent"
        case .outdated: ask.closed?.withdrawn?.why ?? "Out of date"
        case .underWay: nil
        }
    }

    private func waitingLine(ask: ThreadAsk, look: AskLook?) -> String {
        let on = look?.face.flatMap { face in if case .party(let party) = face { party.name } else { nil } }
        let day = ask.at.map { when($0) }
        return [on.map { "Waiting on \($0)" } ?? "Waiting for a reply", day]
            .compactMap(\.self).joined(separator: " · ")
    }

    private func when(_ date: Date, withTime: Bool = false) -> String {
        let day = DeadlineWords.day(date, now: life.now())
        return withTime ? "\(day) \(date.clock)" : day
    }

    private func face(of ask: ThreadAsk, look: AskLook?) -> ItemFace? {
        let recipient = ask.check?.draft?.to ?? keptTo
        let matter = ask.check?.matter ?? ask.check?.onMatters?.first
        let matterFace: ItemFace? =
            switch matter?.icon {
            case "bank": .mark(.bank)
            case "place": .mark(.pin)
            default: matter?.symbol.map { .symbol($0) }
            }
        return look?.face ?? recipient.flatMap { $0.first }.map { .initial(String($0)) } ?? matterFace
    }

    private func icon(of ask: ThreadAsk) -> Glyph.Mark {
        if let check = ask.check {
            if check.draft != nil { return .bubble }
            if check.group == .voice { return .wave }
            if check.group == .fix { return .life }
            if check.payCode != nil || check.needs?.contains(where: { $0.kind == .amount }) == true { return .card }
            if check.options.contains(where: { $0.takes == .person || $0.takes == .personOrName }) { return .person }
            if check.needs?.contains(where: { $0.kind == .event }) == true { return .calendar }
            if check.needs?.contains(where: { $0.kind == .apify }) == true { return .search }
            if check.needs?.contains(where: { $0.kind == .link }) == true { return .pin }
        }
        return ask.closed?.sent != nil ? .bubble : keptIcon ?? .doc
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
