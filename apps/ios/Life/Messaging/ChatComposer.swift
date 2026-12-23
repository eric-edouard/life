import LifeMessaging
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI
import Translation

/// A chat page's field (§10.5): his words for this chat, kept in its `ComposerStore` slot (they survive tabs, chats,
/// sheets and the page being popped), in one row: a merged page's network, the words, the microphone, and the sparkle
/// that gives its place to Send once he writes. Over it only the translation of what goes. Its Send asks a typed card
/// through `MessagingStore.answerSend` and nothing else: never Life's thread. His typing shows in the chat only while his
/// switch for the network and the chat both take it.
struct ChatComposer: View {
    let target: ChatPageTarget
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @FocusState private var isFocused: Bool
    /// His typing in the chat, made once the page shows.
    @State private var typing: ComposerTyping?
    /// A merged page's pick of the chat new sends go through; nil: where their latest message came.
    @State private var via: ChatRef?
    /// The chat what he has here was begun for: a message arriving on another network never moves it.
    @State private var begunIn: ChatRef?
    /// The chat his last Send went to: words given back to an empty field go there again.
    @State private var sentInto: ChatRef?
    @State private var translationFailure: String?
    /// The languages a failed translation lacks, for its Download; the system's own prompt asks him.
    @State private var missing: (from: Locale.Language, to: Locale.Language)?
    @State private var download: TranslationSession.Configuration?
    /// He turned "Write in … → …" off (or picked Send as typed): his words go as he typed them.
    @State private var sendsAsTyped = false
    /// The phone couldn't translate his words: Send takes them as typed meanwhile.
    @State private var isTranslationLacking = false
    private var isBetterWording: Bool { life.composers.rewording.contains(target) }

    private var page: ChatPageStore { life.messaging.page(target) }
    private var sends: ChatSends { life.messaging.sends(target) }
    private var chat: ChatPageChat? { page.read.value?.chat }
    private var owner: ChatList.Owner? { life.messaging.list.read.value?.owner }
    private var slot: ComposerStore<AskAttachment>.Slot { life.composers[target] }
    private var draftEdit: DraftEdit? { life.cards.draftEdit(in: target) }
    /// The draft whose message he rewrites here; nil while he only says what to change.
    private var handEdit: DraftEdit? { draftEdit.flatMap { $0.isByHand ? $0 : nil } }

    /// The chat a new send goes into: the page's own, or on a merged page the network shown in the field.
    private var into: ChatRef? {
        if let handEdit {
            let channel = page.draftCard(handEdit.ref)?.draft?.channel
            return target.chatRef ?? chat?.sendVia?.first { $0.source == channel }
        }
        switch slot.target {
        case .editMessage(_, let own): return own
        case .reply(let id): return page.messages.first { $0.id == id }?.chat
        case nil: return target.chatRef ?? via ?? begunIn ?? chat?.sendsThrough(begun: slot.seenUpTo)
        }
    }

    private var takes: ChatTakes? { into.flatMap { chat?.takes(in: $0) } }
    private var signals: ChatSignals? { into.flatMap { chat?.signals(in: $0) } }

    /// The chat's language (§6.3): the most common of their last 30 messages here, else Life's for the chat.
    private var language: String? { page.language }

    private var isTranslated: Bool { ChatLanguage.isTranslated(language, owner: owner?.languages) }

    /// Whether what goes is translated now: a translated chat, his switch on, and not an edit he hasn't changed yet.
    private var translates: Bool { isTranslated && !sendsAsTyped && !isEditUnchanged }

    /// Editing one of his messages, its words as they were: nothing to translate until he changes them.
    private var isEditUnchanged: Bool {
        guard handEdit == nil, case .editMessage(let id, _)? = slot.target else { return false }
        return slot.text == page.messages.first { $0.id == id }?.text
    }

    /// Every message whose words he may have changed: the draft's he edits, else his own.
    private var bubbles: [ComposerBubble] { handEdit == nil ? slot.bubbles : life.cards.draftEditBubbles(in: target) }

    /// Where the ones that show over the field are in `bubbles`: the message he edits, else each with words.
    private var translatedOver: [Int] {
        bubbles.indices.filter { (handEdit == nil || $0 == handEdit?.bubble) && !bubbles[$0].words.isEmpty }
    }

    /// The words are already in the chat's language: nothing to translate, so no row and they go as he wrote them.
    /// The one check both use, so they never disagree.
    private func isInChatLanguage(_ bubble: ComposerBubble) -> Bool {
        guard let language else { return false }
        if bubble.translatedFrom == bubble.words { return bubble.translated == bubble.words && !bubble.isReworded }
        return ChatLanguage.detect(bubble.words).map { ChatLanguage.isSame($0, language) } == true
    }
    private var isAllInChatLanguage: Bool {
        let written = bubbles.filter { !$0.words.isEmpty }
        return !written.isEmpty && written.allSatisfy(isInChatLanguage)
    }
    /// What goes now is a translation of his words.
    private var goesTranslated: Bool { translates && !isTranslationLacking && !isAllInChatLanguage }

    private var canSend: Bool { into.map { life.messaging.canSend(in: target, through: $0.source) } ?? false }
    private var draftRevision: String {
        page.drafts.map { "\($0.requestForOwner):\($0.cardVersion)" }.joined(separator: ",")
    }
    private var isDraftEditReady: Bool {
        guard let submission = life.cards.captureDraftEditSubmission(in: target) else { return false }
        // Nothing to save: Done only closes it.
        if submission.edit.isByHand, submission.changed.isEmpty { return true }
        return !life.isOutOfReach && submission.isComplete && !sends.answeringDrafts.contains(submission.edit.ref)
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if showsTranslation {
                translation.appears(AnyTransition(GlassTravel(edge: .bottom)))
            }
            field
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
        .motion(Motion.standard, value: showsTranslation)
        .task(id: translationKey) { await translate() }
        .onChange(of: [handEdit?.ref ?? "", goesTranslated ? "translated" : ""], initial: true) {
            life.cards.setDraftEditTranslated(goesTranslated, in: target)
        }
        .downloadsTranslation(download) {
            // Asked; the words translate again, downloaded or not.
            download = nil
            await translate()
        }
        .onAppear {
            sends.giveBack = { [life, target, via = $via, sentInto = $sentInto] back in
                if life.composers[target].isEmpty, let sent = sentInto.wrappedValue { via.wrappedValue = sent }
                life.composers[target].giveBack(back, file: AskAttachment.init(returned:))
            }
            if typing == nil {
                let typing = ComposerTyping { reportTyping($0) }
                typing.isAllowed = isTypingShown
                self.typing = typing
            }
        }
        .onChange(of: isTypingShown, initial: true) { _, isShown in typing?.isAllowed = isShown }
        // Nothing waits on reach: held Sends go back to the field, never asked later on their own.
        .onChange(of: canSend) { _, can in if !can { sends.stopHolding() } }
        .onChange(of: scenePhase) { _, phase in if phase == .background { typing?.stop() } }
        .onChange(of: slot.isEmpty, initial: true) { _, isEmpty in begunIn = isEmpty ? nil : into }
        .onChange(of: draftEdit) { old, edit in
            sends.clearRefusal()
            if edit != nil {
                isFocused = true
                // One Life did not take opens again: on the draft as it is now.
                followDraft()
            } else if old != nil {
                isFocused = false
            }
        }
        .onChange(of: draftRevision) {
            sends.redrafted(page.drafts)
            followDraft()
        }
        .onDisappear {
            typing?.stop()
            sends.stopHolding()
        }
    }

    /// His edit stands while its card is on the page in the words he opened: on a new version of them (his last Done) it
    /// goes on, naming that one. The words changed under it, or the card went: what he wrote is his own message now.
    private func followDraft() {
        guard page.read.value != nil, let submission = life.cards.captureDraftEditSubmission(in: target) else { return }
        let shown: LifeWire.ChatPage.DraftCard? = page.draftCard(submission.edit.ref)
        guard shown?.cardVersion != submission.edit.cardVersion,
            // Not read yet: the page still has the version his last Done replaced.
            !life.cards.isSavingEdit(of: submission.edit.ref, cardVersion: shown?.cardVersion)
        else { return }
        let stands: Bool =
            switch submission.edit.kind {
            case .byHand(let original): shown?.draft?.bubbleWords == original
            // What to change stays his while the draft he sees moves.
            case .byWords: shown?.canRevise == true
            }
        if stands {
            var edit = submission.edit
            edit.cardVersion = shown?.cardVersion
            life.cards.beginDraftEdit(edit, in: target)
            return
        }
        life.cards.cancelDraftEdit(in: target)
        let isThere: Bool = shown?.draft?.bubbleWords == submission.going?.map(\.text)
        guard !submission.changed.isEmpty, !isThere else { return }
        life.composers[target].giveBack(
            [ReturnedSend(bubbles: submission.changed.map { ComposerBubble(words: submission.words[$0]) })],
            file: AskAttachment.init(returned:))
    }

    // MARK: Over the field

    private var isCurrentDraftRedrafting: Bool {
        page.drafts.contains { sends.redrafting.contains($0.requestForOwner) }
    }

    private static let unpairedNoticeID = UUID()
    private static let movedNoticeID = UUID()
    private static let refusalNoticeID = UUID()
    private static let draftAskNoticeID = UUID()

    private var recipientFirstName: String {
        chat?.name.split(separator: " ").first.map(String.init) ?? ""
    }

    /// Pair again, the thread moved, or Life's refusal: shown inside the composer's built-in `ComposerErrorCard`.
    private var composerNotice: PendantNotice? {
        if life.messaging.isUnpairedToSend {
            return PendantNotice(
                id: Self.unpairedNoticeID,
                tone: .warning,
                title: PhoneCopy.pairAgainToSend,
                subtitle: nil,
                actionLabel: GlanceCopy.pairAgain,
                action: { door.open(.settings(.phone(.pair))) },
                dismiss: nil
            )
        }
        if let who = sends.movedBy, isCurrentDraftRedrafting || !slot.isEmpty {
            return PendantNotice(
                id: Self.movedNoticeID,
                tone: .info,
                title: isCurrentDraftRedrafting
                    ? "\(who) wrote since this draft"
                    : "\(who) wrote while you were typing",
                subtitle: isCurrentDraftRedrafting ? "Life is redrafting…" : "Your text is kept.",
                dismiss: { sends.clearMovedBy() }
            )
        }
        if let refusal = sends.refusal {
            let copy = ChatSends.humanizeRefusal(
                refusal,
                recipient: recipientFirstName.isEmpty ? nil : recipientFirstName)
            return PendantNotice(
                id: Self.refusalNoticeID,
                tone: .warning,
                title: copy.title,
                subtitle: copy.subtitle,
                dismiss: { sends.clearRefusal() }
            )
        }
        if let failure = reply.failure {
            let copy = ChatSends.humanizeRefusal(failure, recipient: nil)
            return PendantNotice(
                id: Self.draftAskNoticeID,
                tone: .warning,
                title: copy.title,
                subtitle: copy.subtitle,
                dismiss: { reply.forget() }
            )
        }
        return nil
    }

    private var reply: DraftReply { DraftReply(life: life, target: target) }

    /// Send's place while he has nothing here: a draft from Life. With one open, its own row has the sparkle.
    private var sparkle: ComposerSparkle {
        let hasDraft = !reply.openDrafts.isEmpty
        let canDraft = reply.chat != nil && !reply.isDrafting && !hasDraft && !life.isOutOfReach
        return ComposerSparkle(
            label: DraftReplyAsk.words, isShown: draftEdit == nil && slot.isEmpty && !hasDraft,
            holdsSlot: !hasDraft || draftEdit != nil, act: canDraft ? { reply.start() } : nil)
    }

    /// "Shorter", "Warmer": the change he would have written, sent at once.
    private func quickEdit(_ label: String) {
        guard let open = life.cards.captureDraftEditSubmission(in: target), !open.edit.isByHand else { return }
        changeDraft(DraftEditSubmission(session: open.session, edit: open.edit, words: [label]), isQuick: true)
    }

    private var showsTranslation: Bool {
        isTranslated && (draftEdit == nil || handEdit != nil) && !isEditUnchanged
            && translatedOver.contains { !isInChatLanguage(bubbles[$0]) }
    }

    /// In the composer's glass, tinted with the page so what scrolls under it never shows through as a blob.
    private var translation: some View {
        TranslationRow(
            from: languageName(hisLanguage), to: languageName(language),
            isOn: Binding(get: { !sendsAsTyped }, set: { sendsAsTyped = !$0 }),
            going: Binding(
                get: { translatedOver.compactMap { bubbles[$0].translated } },
                set: { edited in rewordBubbles(edited) }),
            backTranslations: translatedOver.map { bubbles[$0].isReworded ? bubbles[$0].backTranslation : nil },
            isTranslating: translatedOver.contains { bubbles[$0].translatedFrom != bubbles[$0].words },
            isUnavailable: isTranslationLacking,
            failure: translationFailure,
            fixes: isTranslationLacking ? translationFixes : [], look: .of(into?.source),
            canBetterWord: !life.isOutOfReach, isBetterWordingBusy: isBetterWording, betterWording: betterWording
        )
        .glassEffect(.bar, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .glassEffectTransition(.materialize)
    }

    /// A failed translation is never a dead end: Send takes his words as typed, and the language can download.
    private var translationFixes: [(String, () -> Void)] {
        guard let missing else { return [] }
        return [
            (
                "Download \(languageName(missing.to.languageCode?.identifier))",
                { download = .init(source: missing.from, target: missing.to) }
            )
        ]
    }

    /// The network his next message goes on, only where he has a choice; a reply or an edit goes where its message is.
    /// Until the page is read the list's row stands in, so the words never move when it comes.
    private var network: ComposerNetwork? {
        let row = chat == nil ? life.messaging.heldRow(target)?.sendVia : nil
        guard draftEdit == nil, let choices = chat?.sendChoices ?? row?.choices, !choices.isEmpty,
            let into = into ?? row?.into
        else { return nil }
        return ComposerNetwork(chats: slot.target == nil ? choices : [into], into: into) { picked in
            via = picked
            // What he had seen is the picked chat's own newest: Life stops a send by what came in that chat.
            if life.composers[target].seenUpTo != nil { life.composers[target].seenUpTo = page.newest(in: picked) }
            sends.clearRefusal()
        }
    }

    // MARK: The field

    private var field: some View {
        AskField(
            owner: .chat(target), text: text, attachments: attachments, chat: into,
            // The + is there until the page says this chat takes no file: arriving late, it would push the words.
            canAttach: chat == nil || takes?.file == true, isWorking: false, isFocused: $isFocused,
            contextPrompt: "Message",
            pendantNotice: composerNotice,
            draftEdit: draftEdit,
            givenBack: Binding(
                get: { draftEdit == nil ? slot.rows : [] }, set: { life.composers[target].rows = $0 }),
            send: { completed in
                guard text.wrappedValue == completed else { return }
                send()
            }, stop: {},
            cancelDraftEdit: cancelDraftEdit,
            messageTarget: messageTarget, cancelMessageTarget: cancelMessageTarget,
            isSendReady: draftEdit != nil
                ? isDraftEditReady
                : (canSend && card.map { $0.editedMessage != nil || $0.seenUpTo != nil } == true),
            network: network, sparkle: sparkle,
            pickQuickEdit: quickEdit
        )
        .accessibilityIdentifier(AID.chatComposer)
    }

    /// ✕ over the field: the message is as it was. Others he changed are saved, as Done would; while they can't be, he
    /// goes to the first of them, so nothing he wrote is lost.
    private func cancelDraftEdit() {
        guard handEdit != nil else {
            isFocused = false
            Motion.animate(Motion.keyboard) { life.cards.cancelDraftEdit(in: target) }
            return
        }
        Motion.animate(Motion.keyboard) { life.cards.undoDraftBubble(in: target) }
        guard let left = life.cards.captureDraftEditSubmission(in: target), let first = left.changed.first else {
            return
        }
        if isDraftEditReady {
            life.saveDraftEdit(left, in: target)
        } else {
            Motion.animate(Motion.standard) { life.cards.editDraftBubble(first, in: target) }
        }
    }

    /// The message his Send replies to or edits, over the field.
    private var messageTarget: FieldBar.Kind? {
        switch slot.target {
        case .reply(let id):
            let message = page.messages.first { $0.id == id }
            let words = message.map {
                $0.text.isEmpty ? $0.files.first.map { ChatPage.word(of: $0.kind) } ?? "" : $0.text
            }
            let who = message.map { $0.fromMe ? GlanceCopy.you : $0.sender?.name ?? chat?.name ?? "" }
            return .replying(to: who ?? "", quote: words ?? "")
        case .editMessage(let id, _):
            return .editingMessage(original: page.messages.first { $0.id == id }?.text ?? "")
        case nil:
            return nil
        }
    }

    /// No longer replying; no longer editing, its words gone with it and his own back.
    private func cancelMessageTarget() {
        if case .editMessage? = slot.target {
            life.composers[target].clear()
        } else {
            life.composers[target].target = nil
        }
    }

    /// The field's own words: a draft edit's while one is open here, else the chat's slot, where his first keystroke
    /// notes the newest message he had seen.
    private var text: Binding<String> {
        Binding(
            get: { draftEdit != nil ? life.cards.draftEditWords(in: target) : slot.text },
            set: { words in
                if draftEdit != nil { return life.cards.setDraftEditWords(words, in: target) }
                var slot = life.composers[target]
                if slot.isEmpty, !words.isEmpty, let into { slot.seenUpTo = page.newest(in: into) }
                slot.text = words
                life.composers[target] = slot
                sends.clearRefusal()
                typing?.changed(to: words)
            })
    }

    private var attachments: Binding<[AskAttachment]> {
        Binding(
            get: { life.composers[target].attachments },
            set: {
                life.composers[target].attachments = $0
                sends.clearRefusal()
            })
    }

    /// What Send would ask now; nil while it may not go (nothing, a file still uploading, a bubble translating).
    private var card: OwnerComposedMessage? {
        let files = slot.attachments.compactMap(\.sent)
        guard let into, files.count == slot.attachments.count else { return nil }
        return slot.ownerComposedMessage(
            into: into, isTranslated: goesTranslated, files: files,
            newest: page.newest(in: into))
    }

    // MARK: Acts

    private func send() {
        typing?.stop()
        if let submission = life.cards.captureDraftEditSubmission(in: target) {
            submission.edit.isByHand ? life.saveDraftEdit(submission, in: target) : changeDraft(submission)
            return
        }
        guard let card, card.editedMessage != nil || card.seenUpTo != nil else { return }
        sentInto = into
        life.composers[target].clear()
        Task { await sends.send(card) }
    }

    /// "Change something…" sent: its words revise the draft's own card (`answer_request_for_owner` `revise`), never Ask
    /// Life. Not taken (out of reach, refused, the card edited since), his words open here again on the card as the page
    /// shows it now, Life's refusal over the field (`sends.refusal`); with the card gone, nothing is left to change.
    /// A quick edit (`isQuick`) opens with an empty field, so its chips are there to tap again.
    private func changeDraft(_ submission: DraftEditSubmission, isQuick: Bool = false) {
        Motion.animate(Motion.keyboard) { life.cards.cancelDraftEdit(in: target) }
        Task {
            guard let end = await sends.change(submission), !end.isTaken,
                let shown = page.draftCard(submission.edit.ref), shown.canRevise,
                life.cards.draftEdit(in: target) == nil
            else { return }
            var edit = submission.edit
            edit.cardVersion = shown.cardVersion
            life.cards.beginDraftEdit(edit, in: target)
            if !isQuick { life.cards.setDraftEditWords(submission.words.first ?? "", in: target) }
        }
    }

    /// His typing, said to the chat; finished even if the app goes away meanwhile.
    private func act(typing isOn: Bool) async {
        guard let chat = into else { return }
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "typing") { awake.end() }
        await life.messaging.act(.typing(isOn, in: chat))
        awake.end()
    }

    private var isTypingShown: Bool { signals?.typing == true && takes?.typing == true }

    // MARK: Translation

    /// What the translation follows: each bubble's words, and each reworded one awaiting what it says back.
    private var translationKey: [String] {
        guard translates else { return [] }
        return [language ?? ""] + bubbles.map { "\($0.words)|\($0.isReworded && $0.backTranslation == nil)" }
    }

    /// Where the words to translate are, when they are a draft's.
    private var editedWords: ComposerStore<AskAttachment>.Words? {
        guard handEdit != nil else { return nil }
        return .init(
            read: { [life, target] in life.cards.draftEditBubbles(in: target) },
            write: { [life, target] in life.cards.setDraftEditBubble($0, $1, in: target) })
    }

    /// Each bubble whose words changed, into the chat's language on the phone; each reworded one, back into his.
    /// Words he already wrote in the chat's language go as typed, never asked of Translation.
    private func translate() async {
        guard translates, let language else { return }
        (translationFailure, missing, isTranslationLacking) = (nil, nil, false)
        let issue = await life.composers.translate(
            in: target, of: editedWords, into: language, his: hisLanguage ?? "en"
        ) {
            text, from, to in
            try await OnDeviceTranslation.translate(
                text, from: Locale.Language(identifier: from), to: Locale.Language(identifier: to))
        }
        guard !Task.isCancelled else { return }
        if case .missing(let from, let to) = issue {
            missing = (Locale.Language(identifier: from), Locale.Language(identifier: to))
            translationFailure = "\(languageName(to)) isn’t downloaded on this iPhone. Send goes as you typed it."
            isTranslationLacking = true
        } else {
            missing = nil
        }
    }

    /// He changed what goes: kept exactly, and said back in his language before it may go.
    private func rewordBubbles(_ edited: [String]) {
        for (i, words) in zip(translatedOver.filter { bubbles[$0].translated != nil }, edited)
        where bubbles[i].translated != words {
            var bubble = bubbles[i]
            (bubble.translated, bubble.isReworded, bubble.backTranslation) = (words, true, nil)
            if handEdit != nil {
                life.cards.setDraftEditBubble(i, bubble, in: target)
            } else {
                life.composers[target].bubbles[i] = bubble
            }
        }
    }

    /// "Better wording": each bubble from his provider, as he writes in this chat.
    private func betterWording() {
        guard let into, let language else { return }
        if !isTranslationLacking { translationFailure = nil }
        Task {
            let error = await life.composers.betterWording(in: target, of: editedWords) { words in
                await life.messaging.betterWording(words, into: language, in: into)
            }
            if let error { translationFailure = "No better wording: \(error.reason)" }
        }
    }

    private var hisLanguage: String? { owner?.languages?.first }

    private func languageName(_ code: String?) -> String {
        code.flatMap { Locale.current.localizedString(forLanguageCode: $0) } ?? "your language"
    }
    private func reportTyping(_ isOn: Bool) { Task { await act(typing: isOn) } }

}
