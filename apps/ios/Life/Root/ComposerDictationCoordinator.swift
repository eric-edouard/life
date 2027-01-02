import FieldDictation
import Glance
import LifeMessaging
import LifeReadState
import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeWire
import LifeUI
import Library
import OwnerSettings
import ServerAPI
import Sharing
import SwiftUI
import UIKit

extension RootView {
    func askRef(of page: OutsideThread, fallbackAskPages: [UUID] = []) -> String? {
        Self.askRef(of: page, fallbackAskPages: fallbackAskPages, cards: cards, matters: matters)
    }

    @MainActor static func askRef(
        of page: OutsideThread, fallbackAskPages: [UUID] = [], cards: ThreadRequests, matters: ReadStore<Matter>
    ) -> String? {
        if case .matter(let presentation) = page {
            return cards.composerRef(onMatter: matters[presentation.matterId].value?.requestsForOwner ?? [])
        }
        guard case .ask(let presentation) = page else { return nil }
        return switch presentation.kind {
        case .ref(let id, _, _), .evidence(let id, _, _): cards.latestRef(from: id)
        default:
            cards.openedAsk(for: presentation.id)
                ?? (fallbackAskPages.isEmpty ? nil : cards.openRef(onTop: fallbackAskPages))
        }
    }

    /// The active draft edit when its Ask or matter page is on top, or when editing a live draft inline on the Life
    /// thread root; an edit under another page never hijacks Life's chat field.
    func activeDraftEdit(state: RootViewState) -> DraftEdit? {
        guard !isFieldHeldByPendant(state: state) else { return nil }
        return Self.activeDraftEdit(door: state.door, cards: cards, matters: matters, life: life)
    }

    @MainActor static func activeDraftEdit(
        door: OutsideThreadDoor, cards: ThreadRequests, matters: ReadStore<Matter>, life: LifeStore
    ) -> DraftEdit? {
        guard let edit = cards.draftEdit() else { return nil }
        if edit.isAnsweringCard {
            guard let ask = cards.askOnAMatter(edit.ref), ask.isAnswerable,
                let card = ask.requestForOwner, card.cardVersion == edit.cardVersion
            else { return nil }
            if let top = door.topField {
                return askRef(of: top, fallbackAskPages: door.askPages, cards: cards, matters: matters) == edit.ref
                    ? edit : nil
            }
            return door.selectedTab == .life && cards.canAnswerCardInThread(edit.ref, cardVersion: edit.cardVersion)
                ? edit : nil
        }
        if let top = door.topField {
            return askRef(of: top, fallbackAskPages: door.askPages, cards: cards, matters: matters) == edit.ref
                ? edit : nil
        }
        guard door.selectedTab == .life,
            cards.canEditDraftInThread(
                edit.ref,
                isDiscarded: { card in
                    life.isDraftDiscarded(card.ref, cardVersion: card.cardVersion, options: card.options)
                })
        else { return nil }
        return edit
    }

    private func activeNamingRef(state: RootViewState) -> String? {
        guard let naming = cards.naming, let top = state.door.topField,
            askRef(of: top, fallbackAskPages: state.door.askPages) == naming
        else { return nil }
        return naming
    }

    /// The field of what he sees: the thread's run is the pages' too, unless a dictation of the thread's goes on.
    func dictationRun(state: RootViewState) -> FieldDictationRun {
        dictationRun(of: fieldOwner(state: state), state: state)
    }

    func dictationRun(of owner: ComposerOwner, state: RootViewState) -> FieldDictationRun {
        owner == .thread || (!state.dictations.isThreadKept && owner.continuesComposer(into: .thread))
            ? state.dictations.thread : state.dictations.page
    }

    @ViewBuilder
    func askField(under page: OutsideThreadDoor.Shown?, state: RootViewState) -> some View {
        let bindable = Bindable(state)
        let currentFieldOwner = fieldOwner(state: state)
        if hostMove.isMoving {
            HostMovePausedBar(
                onConnect: { openHostMoveScanner(autoScan: true, state: state) },
                onManualCode: { openHostMoveScanner(autoScan: false, state: state) }
            )
            .composerBarInsets(sideBar: sideBar, isKeyboardUp: state.isKeyboardUp)
        } else {
            // While naming or editing a draft on the active tab's top page, the field binds directly to `ThreadRequests`'s
            // own state (`namingWords` / `draftEditWords`) so the visible text has one owner until accepted or cancelled.
            // Under a page, the thread's field stays as he left it while its dictation goes on.
            let isKept =
                page == nil && currentFieldOwner != .thread && state.dictations.isThreadKept
                && !state.door.isRootVisible(.life)
            let isNaming = !isKept && activeNamingRef(state: state) != nil
            let edit = isKept ? nil : activeDraftEdit(state: state)
            let owner = isKept ? .thread : currentFieldOwner
            let isEditingDraft = edit != nil
            let fieldText: Binding<String> =
                if isNaming {
                    Binding(get: { cards.namingWords }, set: { cards.namingWords = $0 })
                } else if isEditingDraft {
                    Binding(get: { cards.draftEditWords() }, set: { cards.setDraftEditWords($0) })
                } else if isKept {
                    Binding(
                        get: { state.dictations.held?.text ?? state.text }, set: { state.dictations.held?.text = $0 })
                } else {
                    bindable.text
                }
            let currentChangedReminder = changedReminder(state: state)
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if let currentChangedReminder, currentChangedReminder.asks == .change {
                    ReminderChanges(reminder: currentChangedReminder.reminder) {
                        send($0, owner: owner, edit: edit, state: state)
                    }
                    .disabled(!state.text.isEmpty)
                    .appears(Motion.fade)
                }
                AskField(
                    owner: owner,
                    text: fieldText,
                    attachments: isKept
                        ? Binding(
                            get: { state.dictations.held?.attachments ?? state.attachments },
                            set: { state.dictations.held?.attachments = $0 }) : bindable.attachments,
                    look: edit.flatMap { cards.askOnAMatter($0.ref)?.requestForOwner?.draft }
                        .flatMap { $0.isMail ? nil : .of($0.channel) },
                    canAttach: !isNaming,
                    canTakeShares: state.door.isTopLayer(nil, in: .life),
                    startsTalking: state.startsTalking ? bindable.startsTalking : nil,
                    // Only show Stop on the main Life thread; Request/Matter/Profile overlays always show Send (and steer).
                    isWorking: currentFieldOwner == .thread && thread.canStop && !isNaming,
                    isFocused: $isAsking,
                    contextPrompt: isNaming
                        ? "Type or say their name"
                        : currentChangedReminder?.asks.prompt
                            ?? (isKept ? nil : activeOverlayContext(state: state)?.prompt)
                                ?? (isAnsweringQuestion(state: state) ? "Your answer" : nil),
                    spokenPrompt: isNaming ? nil : currentChangedReminder?.spokenPrompt,
                    promptSuggestion: thread.offeredPromptSuggestion,
                    pendant: pendantComposer(state: state),
                    pendantNotice: edit == nil ? pendantNotice(state: state) : nil,
                    draftEdit: edit,
                    send: isNaming
                        ? { _, _ in
                            isAsking = false
                            UIApplication.shared.sendAction(
                                #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                            let target = life.pairedLife
                            Task { await life.nameTyped(for: target) }
                        } : { send($0, owner: owner, edit: edit, input: $1, state: state) },
                    onQueue: currentFieldOwner == .thread && thread.canStop && !isNaming && !isEditingDraft
                        && !isAnsweringQuestion(state: state)
                        ? { queueSend($0, input: $1, state: state) } : nil,
                    stop: { Task { await thread.stop() } },
                    cancelDraftEdit: cancelDraftEdit,
                    messageTarget: replyBar(state: state),
                    cancelMessageTarget: {
                        Motion.animate { thread.replyTarget = nil }
                    },
                    liveVoice: threadLiveVoice(isNaming: isNaming, isEditingDraft: isEditingDraft, state: state),
                    liveVoiceSession: currentFieldOwner == .thread ? talk : nil,
                    pickQuickEdit: { label in
                        cards.setDraftEditWords(label)
                        send(label, owner: owner, edit: edit, state: state)
                    },
                    dictationRun: isKept ? state.dictations.thread : dictationRun(state: state)
                )
            }
            .composerBarInsets(sideBar: sideBar, isKeyboardUp: state.isKeyboardUp)
        }
    }

    /// A pendant ask holds the thread's field; words he typed keep it (`AskComposer.isPendantActive`).
    private func isFieldHeldByPendant(state: RootViewState) -> Bool {
        pendantComposer(state: state) != nil && state.text.isEmpty
    }

    /// The answer he replies to, over the thread's field alone; a pendant ask in that field is not the reply.
    private func replyBar(state: RootViewState) -> FieldBar.Kind? {
        guard state.door.topField == nil, !isFieldHeldByPendant(state: state), let target = thread.replyTarget else {
            return nil
        }
        return target.question == nil ? .replying(to: "Life", quote: target.quote) : .answering(question: target.quote)
    }

    private func isAnsweringQuestion(state: RootViewState) -> Bool {
        if case .answering = replyBar(state: state) { true } else { false }
    }

    /// The reminder his next words are about, in the thread's field alone.
    func changedReminder(state: RootViewState) -> LifeThread.ChangedReminder? {
        state.door.topField == nil && !isFieldHeldByPendant(state: state) ? thread.changedReminder : nil
    }

    private func pendantComposer(state: RootViewState) -> PendantComposer? {
        guard state.door.topField == nil, let ask = thread.heyLifeBubble, ask.sent == nil else { return nil }
        switch ask.phase {
        case .listening, .transcribing:
            return PendantComposer(
                ask: ask,
                send: { thread.sendHeyLifeWords() },
                // One animation for the field, its bar and the thread over it: they close together.
                cancel: { Motion.animate { thread.cancelHeyLife(ask: ask.id) } }
            )
        default:
            return nil
        }
    }

    private func pendantNotice(state: RootViewState) -> PendantNotice? {
        guard state.door.topField == nil else { return nil }
        if let ask = thread.heyLifeBubble, case .ended(let end) = ask.phase {
            let shown = HeyLifePresentation(ask)
            let (tone, title, subtitle): (PendantNotice.Tone, String, String) =
                switch end {
                case .uploadFailed:
                    (.warning, "Pendant couldn’t send yet", "It will try again automatically.")
                case .offline:
                    (.info, "You’re offline", "Life will hear your pendant when you’re back.")
                case .macNotAnswering:
                    hostUpdates.isUpdatingComputer
                        ? (.info, "Your computer is updating", "Life will hear your pendant once it’s back.")
                        : (.warning, "Your computer isn’t answering", "Life will hear your pendant once it’s back.")
                case .unknownPhone:
                    (.warning, "Your computer doesn’t know this \(DestinationCopy.phone)", "Open Life.")
                case .pendantDropped:
                    (.warning, "Pendant disconnected", "Life will hear your request once it syncs.")
                case .liveLost:
                    (.info, "Live listening stopped", "Life will hear your request once it syncs.")
                case .transcriptionOff:
                    (.warning, "Transcription is off", "Turn it on so Life can hear your pendant.")
                case .wakeRefused:
                    (.warning, "Hey Life is turned off", "Enable Hey Life in Settings to use wake words.")
                case .noNews:
                    (.info, "Pendant didn’t catch a request", "Say Hey Life again if you still want it.")
                case .spokenCancelled:
                    (.info, "Hey Life heard, cancelled", "You called it off, so Life did nothing.")
                }
            return PendantNotice(
                id: ask.id,
                tone: tone,
                title: title,
                subtitle: subtitle,
                actionLabel: shown.action?.label,
                action: shown.action != nil ? { openAppURL(shown.link, isInApp: true) } : nil,
                dismiss: { thread.cancelHeyLife(ask: ask.id) }
            )
        }
        if let noticeID = state.voiceRefusalNoticeID {
            return PendantNotice(
                id: noticeID,
                tone: .info,
                title: "Life didn’t recognize your voice",
                subtitle: "Say Hey Life to try again.",
                actionLabel: nil,
                action: nil,
                dismiss: { state.voiceRefusalNoticeID = nil }
            )
        }
        return nil
    }

    func reconcileVoiceRefusalNotice(state: RootViewState) {
        let entries = thread.entries
        let refusals = entries.filter {
            $0.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && OwnerVoiceRecovery.isSpokenVoiceRefusal(
                    isFailed: $0.phase == .failed,
                    hasAnswer: $0.answer != nil,
                    hasTurn: $0.spoken?.turn != nil,
                    failure: $0.failure)
                // The notice says his voice wasn't recognized: only where Life said exactly that.
                && $0.failure == OwnerVoiceRecovery.refusalMessage
        }
        if state.seenUnverifiedRefusalIDs == nil {
            guard !entries.isEmpty else { return }
            state.seenUnverifiedRefusalIDs = Set(refusals.map(\.id))
            state.voiceRefusalBaselineAt = entries.map(\.at).max()
            return
        }
        var seen = state.seenUnverifiedRefusalIDs ?? []
        let baseline = state.voiceRefusalBaselineAt ?? .distantPast
        var newestRefusal: UUID?
        for entry in refusals where !seen.contains(entry.id) {
            seen.insert(entry.id)
            if entry.at > baseline {
                newestRefusal = entry.id
            }
        }
        state.seenUnverifiedRefusalIDs = seen
        if let newestRefusal {
            state.voiceRefusalNoticeID = newestRefusal
        } else if let last = entries.last, !refusals.contains(where: { $0.id == last.id }) {
            // A real new ask or reply clears any previous voice-not-recognized composer notice.
            state.voiceRefusalNoticeID = nil
        }
    }

    /// Puts `words` in the field to send or change, and focuses it.
    func fillAsk(_ words: String, state: RootViewState) {
        // Asked from a page without the field (a chat over search): it is on the thread.
        if !state.door.hasLifeComposer { closeRootOverlays() }
        state.text = words
        isAsking = true
    }

    func replyToAnswer(
        _ entry: ThreadEntry, with picture: (@MainActor () async throws -> AskAttachment)?, state: RootViewState
    ) async {
        if let picture {
            // It is made after his tap: an earlier pairing's never goes to the new computer.
            let (pairing, target) = (cards.pairing, life.pairedLife)
            do {
                let photo = try await picture()
                guard pairing == cards.pairing else { return }
                state.attachments.append(photo)
                life.upload(photo, for: target, isChat: false, chat: nil)
            } catch {
                toasts.post(.noPicture(error), about: .notice("visualPicture"), stay: .seconds(5))
                return
            }
        }
        let words = AnswerPart.plainText(of: AnswerPart.parts(of: entry.answer ?? "")).split(
            whereSeparator: \.isWhitespace
        )
        .joined(separator: " ")
        Motion.animate {
            thread.replyTarget = .init(entry: entry, quote: words.isEmpty ? "Life’s answer" : words)
        }
        // His pendant holds the field: the bar shows once it lets go, and the keyboard would rise over nothing.
        if !isFieldHeldByPendant(state: state) { isAsking = true }
    }

    func answerInOwnWords(_ entry: ThreadEntry, _ question: Int, state: RootViewState) {
        Motion.animate {
            thread.replyTarget = .init(
                entry: entry,
                quote: thread.questionText(question, in: entry).map { AnswerPart.plainText(of: [.markdown($0)]) }
                    ?? "Life’s question",
                question: question)
        }
        if !isFieldHeldByPendant(state: state) { isAsking = true }
    }

    func dismissKeyboard() {
        isAsking = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    /// Single owner for Life's shared composer state across push, pop, replace and loading-to-resolved transitions.
    /// Lives on `RootView` (never gated on `isTopLayer` inside an individual `AskField`) so opening or closing a
    /// pushed page always clears draft text, attachments/uploads and active or writing dictation exactly once. A
    /// dictation begun in the thread goes on instead, its words and files held for the way back.
    func handleComposerOwnerChange(from old: ComposerOwner, to new: ComposerOwner, state: RootViewState) {
        if old == .thread, new != .thread, state.dictations.isThreadKept {
            state.dictations.held = .init(text: state.text, attachments: state.attachments)
            (state.text, state.attachments) = ("", [])
            return
        }
        let dictationRun = dictationRun(of: old, state: state)
        if old.disarmsPendingSend(into: new) {
            dictationRun.dictation.disarmSend()
        }
        let continues = old.continuesComposer(into: new)
        if new == .thread, let held = state.dictations.held {
            if continues {
                // The thread has a dictation of its own: the page's words join it there once written.
                dictationRun.dictation.pause()
            } else {
                state.attachments.forEach { life.uploads.remove($0.upload) }
                dictationRun.suspend(clearProblem: true)
            }
            state.text = [held.text, continues ? state.text : ""].filter { !$0.isEmpty }.joined(separator: " ")
            state.attachments = held.attachments + (continues ? state.attachments : [])
            state.dictations.held = nil
            return
        }
        guard !continues else { return }
        let hadState =
            activeDraftEdit(state: state) != nil || !state.text.isEmpty || !state.attachments.isEmpty
            || dictationRun.dictation.phase != .rest
        if activeDraftEdit(state: state) == nil, !state.text.isEmpty { state.text = "" }
        if !state.attachments.isEmpty {
            state.attachments.forEach { life.uploads.remove($0.upload) }
            state.attachments = []
        }
        if hadState {
            dictationRun.suspend(clearProblem: true)
        }
    }

    /// The words of a dictation whose field he left, into the thread's, or sent when he had tapped Send. A dictation
    /// for a draft or a page waits for that field (`Dictating`).
    func landAside(_ landed: Dictation.Landed?, of run: FieldDictationRun, state: RootViewState) {
        let thread = ComposerOwner.thread.recoveryTargetKey
        guard let landed, state.door.isRootVisible(.life) == false || run !== dictationRun(state: state),
            run === state.dictations.page
                ? fieldOwner(state: state) == .thread : run.dictation.recoveryTarget == thread
        else { return }
        let words = Binding(
            get: { state.dictations.held?.text ?? state.text },
            set: { if state.dictations.held == nil { state.text = $0 } else { state.dictations.held?.text = $0 } })
        var isSent = false
        let hasLanded = run.land(landed, in: words, target: .composer, destination: thread) {
            words.wrappedValue = $0
            isSent = sendAside($0, of: run)
        }
        if hasLanded, run === state.dictations.thread, isAwayFromLife {
            state.dictations.ending = isSent ? .sent : landed.isSendAsked ? .notSent : .kept
        }
    }

    /// Sends the thread's words from wherever he is. What a tap would have to look at first stays in the field.

    func showShare(state: RootViewState) {
        guard !showsDedicatedOnboarding, !state.door.isTopLayer(nil, in: .life),
            !SharedInbox(folder: AppGroup.shares).waiting().isEmpty
        else { return }
        guard cards.draftEdit() == nil, cards.naming == nil else {
            toasts.post(
                Toast(mark: .clip, title: "What you shared waits in the Life chat"), about: .notice("share"),
                stay: .seconds(5))
            return
        }
        toThread(animated: false)
        thread.scroll.go(.bottom)
    }

    /// ✕ over the field: the message is as it was; others he changed are saved, or, while they can't be, he goes to the
    /// first of them.
    private func cancelDraftEdit() {
        guard cards.draftEdit()?.isByHand == true else {
            cards.cancelDraftEdit()
            return
        }
        cards.undoDraftBubble()
        guard let left = cards.captureDraftEditSubmission(), let first = left.changed.first else { return }
        if left.isComplete, !life.isOutOfReach, !life.state(of: .answer(ref: left.edit.ref)).isRunning {
            life.saveDraftEdit(left)
        } else {
            cards.editDraftBubble(first)
        }
    }

    func send(
        _ words: String, owner: ComposerOwner, edit: DraftEdit?, input: MainSessionRequest.Input? = nil,
        state: RootViewState
    ) {
        guard owner == fieldOwner(state: state), edit == activeDraftEdit(state: state) else { return }
        // Answering a card option that needs words (or "Something else") in the shared composer: goes directly through
        // `answerTapped` with the exact card version seen, never to `ask_life` or a person.
        if let edit, case .answeringCard(let option, _) = edit.kind {
            let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, !life.state(of: .answer(ref: edit.ref)).isRunning else { return }
            guard let ask = cards.askOnAMatter(edit.ref), ask.isAnswerable,
                let card = ask.requestForOwner, card.cardVersion == edit.cardVersion
            else {
                cards.setAsideDraftEdit(edit.ref)
                return
            }
            let request = AnswerRequest(
                ref: edit.ref, options: option.map { [$0] } ?? [], note: trimmed, cardVersion: edit.cardVersion)
            // Dictation can send directly without first updating the field.
            cards.setDraftEditWords(words)
            guard let submission = cards.captureDraftEditSubmission() else { return }
            let target = life.pairedLife
            Task {
                await life.answerTapped(request, on: card, for: target) { outcome in
                    if cards.settleCardAnswer(submission, request: request, as: outcome) { isAsking = false }
                }
            }
            return
        }
        // Hand-editing a draft in the same persistent field updates the draft and stays on the Ask; capture the
        // session and exact visible words at Send tap time so nothing entered after the tap is ever consumed or cleared.
        if edit != nil, let submission = cards.captureDraftEditSubmission() {
            guard submission.isComplete,
                !life.state(of: .answer(ref: submission.edit.ref)).isRunning
            else { return }
            life.saveDraftEdit(submission)
            return
        }
        // Wait until an opening Ask, Matter, or Profile overlay resolves before routing Send so words never leak into
        // the main chat or target a failed link.
        guard !isResolvingOverlay(state: state) else { return }
        // His photos and files go once Life's Mac holds every one (Send is off until then); with files, words about a
        // matter go to Life, not its conversation (`LifeThread.tell`).
        let files = state.attachments.compactMap(\.sent)
        guard files.count == state.attachments.count else { return }
        // An open Ask, Matter, or Profile sends a normal turn about that item and returns to the main chat.
        let about = activeOverlayContext(state: state)
        // Typing or speaking a name while on a voice card names that voice directly instead of leaving for the main chat.
        if files.isEmpty, let about, cards.ask(about.ref)?.requestForOwner?.group == .voice,
            let handler = life.voiceNameTypedHandler
        {
            state.text = ""
            isAsking = false
            let target = life.pairedLife
            Task { _ = await handler.handle(words, target) }
            return
        }
        let screen = Onboarding.screen(
            screenInFront(state: state), asking: onboarding.next,
            isQuestionShown: life.isPaired && state.isInterviewShown && state.door.lifePath.isEmpty
                && state.door.modals.isEmpty)
        // Words alone answer the question on the bar; with files, or once it closed, they are a reply like any.
        if about == nil, files.isEmpty, let target = thread.replyTarget, let question = target.question,
            thread.answerOpenQuestion(question, in: target.entry, with: words, screen: screen, input: input)
        {
            (thread.replyTarget, thread.changedReminder) = (nil, nil)
            state.text = ""
            isAsking = false
            return
        }
        // Clear the shared composer state before popping overlays so the main thread's composer underneath never
        // briefly flashes the overlay's text or races with AskField's owner-change reset during zoom-back.
        let sentFrom = takeComposerContext(on: screen, state: state)
        let sent =
            if let about {
                thread.tell(
                    about: .init(about.kind, ref: about.ref, title: about.title, line: about.line),
                    matter: about.matter, words, files: files, input: input)
            } else {
                thread.ask(words, files: files, screen: sentFrom, input: input)
            }
        guard sent != nil else { return }
        if about != nil {
            // Back on Life's chat root, to see the answer come.
            closeRootOverlays()
            state.door.closeAll(in: .life)
        } else if screen.tab == Onboarding.setupInterviewTab {
            onboarding.answer(.setupInterview, isLeft: false)
        }
    }

    /// Both Send and Queue need the reply or reminder that was visible before the field folded.
    private func takeComposerContext(on screen: MainSessionScreen, state: RootViewState) -> MainSessionScreen {
        let context = thread.replying(on: screen)
        (thread.replyTarget, thread.changedReminder) = (nil, nil)
        state.text = ""
        isAsking = false
        state.attachments = []
        return context
    }

    private func queueSend(_ words: String, input: MainSessionRequest.Input? = nil, state: RootViewState) {
        guard fieldOwner(state: state) == .thread, activeDraftEdit(state: state) == nil,
            thread.replyTarget?.question == nil
        else { return }
        let files = state.attachments.compactMap(\.sent)
        guard files.count == state.attachments.count else { return }
        let screen = Onboarding.screen(
            screenInFront(state: state), asking: onboarding.next,
            isQuestionShown: life.isPaired && state.isInterviewShown && state.door.lifePath.isEmpty
                && state.door.modals.isEmpty)
        let sentFrom = takeComposerContext(on: screen, state: state)
        Motion.animate(Motion.turn) {
            _ = thread.queueAsk(words, files: files, screen: sentFrom, input: input)
        }
    }

    /// No vertical bar on the side: Life's compact tabs under the field, on every width (owner, 18 Dec 2026).
}
