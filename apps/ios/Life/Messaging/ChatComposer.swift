import LifeMessaging
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A chat page's field (§10.5): his words for this chat, kept in its `ComposerStore` slot (they survive tabs, chats,
/// sheets and the page being popped), in one row: the +, the words, the microphone, and the sparkle
/// that gives its place to Send once he writes (on a merged page Send wears the app it goes through). In a chat in a language he doesn't write, Send first opens `review`, his
/// words and their translation over the page. Its Send asks a typed card through `MessagingStore.answerSend` and nothing
/// else: never Life's thread. A draft's pencil and sparkle turn it into that draft's editor (`draftEdit`), whose words
/// go to its card alone, never to the person; his own wait in the slot meanwhile. His typing shows in the chat only while his
/// switch for the network and the chat both take it.
struct ChatComposer: View {
    private static let readsAgainAfter: Duration = .seconds(5)
    let target: ChatPageTarget
    /// The translation of what he is about to send, over the page (`ChatPage`).
    @Binding var review: TranslationReview?
    /// The draft whose own page this is under, open or closed; nil on the chat's page. There the chat's messages are not
    /// in front of him: it reads the draft from its card, and his Send opens the chat.
    var ask: RequestThreadItem?
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(MessagingStore.self) private var messaging
    @Environment(ComposerStore<AskAttachment>.self) private var composers
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.phoneLayout) private var phoneLayout
    @Environment(\.systemRailEdge) private var rail
    @Environment(\.softwareKeyboardUp) private var isKeyboardUp
    @FocusState private var isFocused: Bool
    /// His typing in the chat, made once the page shows.
    @State private var typing: ComposerTyping?
    /// A merged page's pick of the chat new sends go through; nil: where their latest message came.
    @State private var via: ChatRef?
    /// The chat what he has here was begun for: a message arriving on another network never moves it.
    @State private var begunIn: ChatRef?
    /// What he says holds its chat from the start, as what he types does.
    @State private var isDictating = false
    /// The chat his last Send went to: words given back to an empty field go there again.
    @State private var sentInto: ChatRef?
    /// He turned the translation off: his words go as he typed them.
    @State private var sendsAsTyped = false

    private var page: ChatPageStore { messaging.page(target) }
    private var sends: ChatSends { messaging.sends(target) }
    private var chat: ChatPageChat? { page.read.value?.chat }
    private var owner: ChatList.Owner? { messaging.list.read.value?.owner }
    private var slot: ComposerStore<AskAttachment>.Slot { composers[target] }
    private var draftEdit: DraftEdit? { cards.draftEdit(in: target) }
    /// The draft whose message he rewrites here; nil while he only says what to change.
    private var handEdit: DraftEdit? { draftEdit.flatMap { $0.isByHand ? $0 : nil } }

    /// The chat a new send goes into: the page's own, or on a merged page the network shown on Send.
    private var into: ChatRef? {
        if let handEdit {
            let channel = openCard(handEdit.ref)?.draft?.channel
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

    /// Editing one of his messages, its words as they were: nothing to translate until he changes them.
    private var isEditUnchanged: Bool {
        guard handEdit == nil, case .editMessage(let id, _)? = slot.target else { return false }
        return slot.text == page.messages.first { $0.id == id }?.text
    }

    /// Every message whose words he may have changed: the draft's he edits, else his own.
    private var bubbles: [ComposerBubble] { handEdit == nil ? slot.bubbles : cards.draftEditBubbles(in: target) }

    /// The messages whose words go translated: a translated chat, its switch on, and words not already in its language.
    private var translated: [Int] {
        // What he tells Life about a draft is never a message of the chat's.
        guard draftEdit == nil || handEdit != nil else { return [] }
        guard isTranslated, !sendsAsTyped, !isEditUnchanged, let language else { return [] }
        return bubbles.indices.filter { i in
            let bubble = bubbles[i]
            if bubble.translatedFrom == bubble.words { return bubble.translated != bubble.words }
            return !ChatLanguage.isWritten(bubble.words, in: language)
        }
    }
    /// What goes now is a translation of his words: he reads it over first.
    private var goesTranslated: Bool { !translated.isEmpty }

    /// On a draft's own page nothing goes before the chat and his languages are read: they say whether it is translated.
    private var isRead: Bool {
        ask == nil || (page.read.value != nil && messaging.list.read.value?.owner != nil)
    }
    private var canSend: Bool {
        isRead && into.map { messaging.canSend(in: target, through: $0.source) } ?? false
    }

    /// The draft `ref` as this page has it: its card on its own page, where the chat's may be older.
    private func openCard(_ ref: String) -> OpenCard? {
        if let card = ask?.requestForOwner, card.ref == ref {
            return OpenCard(cardVersion: card.cardVersion, draft: card.draft, canRevise: card.canRevise)
        }
        return page.draftCard(ref).map {
            OpenCard(cardVersion: $0.cardVersion, draft: $0.draft, canRevise: $0.canRevise)
        }
    }
    private struct OpenCard {
        let cardVersion: String
        let draft: RequestForOwner.Draft?
        let canRevise: Bool
    }

    /// The newest message he has in front of him: on a draft's own page, the last its card shows.
    private func newestSeen(in chat: ChatRef) -> MessageRef? {
        ask?.requestForOwner?.draft?.recent?.last?.id.map { MessageRef(source: chat.source, id: $0) }
            ?? page.newest(in: chat)
    }
    /// Whether what he changed in the draft can be saved, as it is or, for his Done, once he read its translation.
    private func isDraftEditReady(reviewed: Bool) -> Bool {
        guard let submission = cards.captureDraftEditSubmission(in: target) else { return false }
        // Nothing to save: Done only closes it.
        if submission.edit.isByHand, submission.changed.isEmpty { return true }
        let isComplete =
            reviewed ? submission.isComplete : submission.words.allSatisfy { $0.contains { !$0.isWhitespace } }
        return !life.isOutOfReach && isComplete && !sends.answeringDrafts.contains(submission.edit.ref)
    }

    /// On the draft's page, reads the chat again until it is read: a read that failed once must not leave his Send off.
    private func readUntilHeCanSend() async {
        while ask != nil, isTopLayer, !isRead, !life.isOutOfReach, !Task.isCancelled {
            await messaging.prepareToSend(in: target)
            if !isRead { try? await Task.sleep(for: Self.readsAgainAfter) }
        }
    }

    var body: some View {
        field
            .preference(key: ChatInteraction.self, value: isFocused ? .typing : .idle)
            .composerBarInsets(sideBar: phoneLayout == .foldedDuo ? rail : nil, isKeyboardUp: isKeyboardUp)
            .onChange(
                of: [handEdit?.ref ?? "", goesTranslated ? "translated" : "", isTopLayer ? "top" : ""], initial: true
            ) {
                if isTopLayer { cards.setDraftEditTranslated(goesTranslated, in: target) }
            }
            // Each translation shows as it lands.
            .onChange(of: bubbles) { _, bubbles in
                guard let shown = review?.indices else { return }
                if shown.allSatisfy(bubbles.indices.contains) { review?.bubbles = shown.map { bubbles[$0] } }
            }
            .onAppear {
                sends.giveBack = { [composers, target, via = $via, sentInto = $sentInto] back in
                    if composers[target].isEmpty, let sent = sentInto.wrappedValue { via.wrappedValue = sent }
                    composers[target].giveBack(back, file: AskAttachment.init(returned:))
                }
                if typing == nil {
                    let typing = ComposerTyping { reportTyping($0) }
                    typing.isAllowed = isTypingShown
                    self.typing = typing
                }
            }
            .task(id: [isTopLayer, isRead, life.isOutOfReach]) { await readUntilHeCanSend() }
            .onChange(of: isTypingShown, initial: true) { _, isShown in typing?.isAllowed = isShown }
            // Nothing waits on reach: held Sends go back to the field, never asked later on their own.
            .onChange(of: canSend) { _, can in if !can { sends.stopHolding() } }
            .onChange(of: scenePhase) { _, phase in if phase == .background { typing?.stop() } }
            .onChange(of: slot.isEmpty && !isDictating, initial: true) { _, isFree in
                // The page not read yet, the network he sees on Send is the list row's.
                begunIn = isFree ? nil : into ?? messaging.heldRow(target)?.sendVia?.into
            }
            .onChange(of: into, initial: true) { _, into in composers.destinations[target] = into }
            // He picked Reply or Edit: the keyboard comes with it.
            .onChange(of: slot.target) { _, target in if target != nil, isTopLayer { isFocused = true } }
            .onChange(of: draftEdit) { old, edit in
                // The page he sees alone has the keyboard.
                guard isTopLayer else { return }
                sends.clearRefusal()
                if let edit {
                    if edit.composerKey != old?.composerKey { isFocused = true }
                    // One Life did not take opens again, its draft gone meanwhile.
                    if ask == nil, !page.drafts.contains(where: { $0.requestForOwner == edit.ref }),
                        cards.ask(edit.ref)?.isAnswerable != true
                    {
                        endEdit(ofGone: edit)
                    }
                } else if let old {
                    let isDiscarded =
                        old.cardVersion.map {
                            DraftTaps.shared.isDiscarded(old.ref, cardVersion: $0)
                        } ?? false
                    if ChatDraftDeletionFocus.shouldKeepFocus(wasFocused: isFocused, isDiscarded: isDiscarded) {
                        reassertFocus()
                    } else {
                        isFocused = false
                    }
                }
            }
            // The draft he changes here went: the edit ends, and its words never become his own message. A changed one is
            // followed as its card shows it (`ThreadRequests.draftShown`).
            .onChange(of: page.drafts.map(\.requestForOwner)) { old, drafts in
                if let edit = draftEdit, old.contains(edit.ref), !drafts.contains(edit.ref) { endEdit(ofGone: edit) }
            }
            .onDisappear {
                typing?.stop()
                // Held sends are the chat page's to give back: it is where they show.
                if ask == nil {
                    sends.stopHolding()
                    sends.endRest()
                    sends.endDraftRoom()
                }
            }
    }

    private func endEdit(ofGone edit: DraftEdit) {
        if page.read.value != nil, edit.kind != .toWrite { cards.draftGone(edit.ref) }
    }

    // MARK: Over the field

    private static let unpairedNoticeID = UUID()
    private static let refusalNoticeID = UUID()
    private static let draftAskNoticeID = UUID()
    private static let strandedNoticeID = UUID()

    private var recipientFirstName: String {
        chat?.name.split(separator: " ").first.map(String.init) ?? ""
    }

    /// Pair again, or Life's refusal: shown inside the composer's built-in `ComposerErrorCard`.
    private var composerNotice: PendantNotice? {
        if messaging.isUnpairedToSend {
            return PendantNotice(
                id: Self.unpairedNoticeID,
                tone: .warning,
                title: PhoneCopy.pairAgainToSend,
                subtitle: nil,
                actionLabel: GlanceCopy.pairAgain,
                action: { door.openSettings(.phone(.pair), zoom: .system) },
                dismiss: nil
            )
        }
        if let stranded = cards.strandedEdits[target] {
            let hasAnother = ask?.requestForOwner != nil || !page.drafts.isEmpty
            return PendantNotice(
                id: Self.strandedNoticeID,
                tone: .info,
                title: hasAnother ? "This draft changed" : "This draft is gone",
                subtitle: "Your edit wasn’t sent.",
                actionLabel: GlanceCopy.copy,
                action: {
                    UIPasteboard.general.string = stranded
                    cards.forgetStrandedEdit(in: target)
                },
                dismiss: { cards.forgetStrandedEdit(in: target) }
            )
        }
        if let refusal = sends.refusal {
            let copy = ChatSendRules.humanizeRefusal(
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
            let copy = ChatSendRules.humanizeRefusal(failure, recipient: nil)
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

    /// Send's place while he has nothing here: a draft from Life. With one open, its own row has the sparkle. Once he has
    /// something Send stands there, ready or not, so he can always pick another app on it.
    private var sparkle: ComposerSparkle {
        let hasDraft = ask != nil || !reply.waitingDrafts.isEmpty
        let canDraft = reply.chat != nil && !reply.isDrafting && !hasDraft && !life.isOutOfReach
        return ComposerSparkle(
            label: DraftReplyAsk.words, isShown: draftEdit == nil && slot.isEmpty && !hasDraft,
            holdsSlot: !hasDraft || draftEdit != nil || !slot.isEmpty, act: canDraft ? { reply.start() } : nil)
    }

    /// "Shorter", "Warmer": the change he would have written, sent at once.
    private func quickEdit(_ label: String) {
        guard let open = cards.captureDraftEditSubmission(in: target), !open.edit.isByHand else { return }
        changeDraft(DraftEditSubmission(session: open.session, edit: open.edit, words: [label]), isQuick: true)
    }

    /// The network his next message goes on, only where he has a choice; a reply or an edit goes where its message is.
    /// Until the page is read the list's row stands in, so the words never move when it comes.
    private var network: ComposerNetwork? {
        let row = chat == nil ? messaging.heldRow(target)?.sendVia : nil
        guard draftEdit == nil, let choices = chat?.sendChoices ?? row?.choices, !choices.isEmpty,
            let into = into ?? row?.into
        else { return nil }
        return ComposerNetwork(chats: slot.target == nil ? choices : [into], into: into) { picked in
            via = picked
            // What he had seen is the picked chat's own newest.
            if composers[target].seenUpTo != nil { composers[target].seenUpTo = page.newest(in: picked) }
            sends.clearRefusal()
        }
    }

    // MARK: The field

    /// "Message Nora": his words go to them, a draft waiting or not.
    private var prompt: String {
        let (row, card) = (messaging.heldRow(target), ask?.requestForOwner)
        let name = chat?.name ?? row?.name ?? card.map { DraftView.Recipient.of($0).name } ?? ""
        let isGroup = chat?.isGroup ?? row?.isGroup ?? (card?.draft?.people != nil)
        // A number or a group is said whole.
        let isFirstEnough = !isGroup && name.first?.isLetter == true
        let short = isFirstEnough ? name.split(separator: " ").first.map(String.init) ?? "" : name
        return short.isEmpty || dynamicTypeSize.isAccessibilitySize ? "Message" : "Message \(short)"
    }

    private var field: some View {
        // What he pressed Send on: words typed for a draft and a message of his own never stand for each other, should
        // the one open have changed since.
        let shown = draftEdit?.composerKey
        return AskField(
            owner: .chat(target), text: text, attachments: attachments, chat: into,
            // The + is there until the page says this chat takes no file: arriving late, it would push the words.
            look: .of(draftEdit.flatMap { openCard($0.ref)?.draft?.channel } ?? into?.source),
            canAttach: chat == nil || takes?.file == true, isWorking: false, isFocused: $isFocused,
            contextPrompt: prompt,
            pendantNotice: composerNotice,
            draftEdit: draftEdit,
            givenBack: Binding(
                get: { draftEdit == nil ? slot.rows : [] }, set: { composers[target].rows = $0 }),
            send: { completed, input in
                guard draftEdit?.composerKey == shown else { return }
                if text.wrappedValue != completed {
                    // Words typed over since are never sent for him. Dictated ones reach the field only here: his Send
                    // ended the recording, so they go as in Life's thread (the owner, 31 Dec 2026); Stop keeps them.
                    guard input == .dictated else { return }
                    text.wrappedValue = completed
                }
                // Send is lit all through a recording: what can't go now stays in the field.
                guard isSendReady else { return }
                send()
            }, stop: {},
            cancelDraftEdit: cancelDraftEdit,
            messageTarget: messageTarget, cancelMessageTarget: cancelMessageTarget,
            isSendReady: isSendReady,
            network: network, sparkle: sparkle, translation: translation, reviewsFirst: goesTranslated,
            pickQuickEdit: quickEdit,
            sendStake: {
                slot.sendStake(into: into, files: slot.attachments.map(\.id.uuidString))
                    + (draftEdit.map { $0.composerKey + text.wrappedValue } ?? "")
            },
            onDictating: { isDictating = $0 }
        )
        .accessibilityIdentifier(AID.chatComposer)
    }

    private var isSendReady: Bool {
        draftEdit != nil ? isDraftEditReady(reviewed: false) : canSend && card(isTranslated: false) != nil
    }

    /// ✕ over the field: the message is as it was. Others he changed are saved, as Done would; while they can't be, he
    /// goes to the first of them, so nothing he wrote is lost.
    private func cancelDraftEdit() {
        guard handEdit != nil else {
            isFocused = false
            Motion.animate(Motion.keyboard) { cards.cancelDraftEdit(in: target) }
            return
        }
        Motion.animate(Motion.keyboard) { cards.undoDraftBubble(in: target) }
        guard let left = cards.captureDraftEditSubmission(in: target), let first = left.changed.first else {
            return
        }
        if isDraftEditReady(reviewed: true) {
            life.saveDraftEdit(left, in: target)
        } else {
            Motion.animate(Motion.standard) { cards.editDraftBubble(first, in: target) }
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
        Motion.animate(Motion.keyboard) {
            if case .editMessage? = slot.target {
                composers[target].clear()
            } else {
                composers[target].target = nil
            }
        }
    }

    /// The field's own words: a draft edit's while one is open here, else the chat's slot, where his first keystroke
    /// notes the newest message he had seen.
    private var text: Binding<String> {
        Binding(
            get: { draftEdit != nil ? cards.draftEditWords(in: target) : slot.text },
            set: { words in
                if draftEdit != nil { return cards.setDraftEditWords(words, in: target) }
                var slot = composers[target]
                if slot.isEmpty, !words.isEmpty, let into { slot.seenUpTo = newestSeen(in: into) }
                slot.text = words
                composers[target] = slot
                sends.clearRefusal()
                typing?.changed(to: words)
            })
    }

    private var attachments: Binding<[AskAttachment]> {
        Binding(
            get: { composers[target].attachments },
            set: {
                composers[target].attachments = $0
                sends.clearRefusal()
            })
    }

    /// What Send would ask now; nil while it may not go (nothing, a file still uploading, a message not translated yet).
    private func card(isTranslated: Bool) -> OwnerComposedMessage? {
        let files = slot.attachments.compactMap(\.sent)
        guard let into, files.count == slot.attachments.count else { return nil }
        return slot.ownerComposedMessage(
            into: into, isTranslated: isTranslated, files: files,
            newest: newestSeen(in: into))
    }

    // MARK: Acts

    private func send() {
        typing?.stop()
        goesTranslated ? openReview() : go()
    }

    /// What he wrote goes, or is saved to his draft: as he typed it, or as its review showed it.
    private func go(isTranslated: Bool = false) {
        if let submission = cards.captureDraftEditSubmission(in: target) {
            if submission.edit.kind == .toWrite {
                Motion.animate(Motion.keyboard) { cards.cancelDraftEdit(in: target) }
                reply.write(about: submission.words.joined(separator: "\n"))
                return
            }
            submission.edit.isByHand ? life.saveDraftEdit(submission, in: target) : changeDraft(submission)
            return
        }
        guard let card = card(isTranslated: isTranslated) else { return }
        sentInto = into
        slot.attachments.forEach { $0.keepPicture() }
        // On a draft's own page that card is read, the chat's drafts maybe not.
        let own = ask?.requestForOwner.flatMap { open in
            open.draft.map { composers.removes($0, in: target) } == true ? open.ref : nil
        }
        let drafts = reply.replaced(by: card).union(own.map { [$0] } ?? [])
        composers[target].clear()
        // At once: the drafts leave in the frame his bubble rises.
        Task.immediate { await sends.send(card, over: drafts) }
        guard ask != nil else { return }
        // Where it goes, fails or waits for Try again.
        isFocused = false
        door.open(.messaging(.chatPage(ChatPagePresentation(target: target, name: chat?.name))), zoom: .system)
    }

    /// "Change something…" sent: its words revise the draft's own card (`answer_request_for_owner` `revise`), never Ask
    /// Life. Not taken (out of reach, refused, the card edited since), his words open here again on the card as the page
    /// shows it now, Life's refusal over the field (`sends.refusal`); with the card gone, they are his to copy.
    /// A quick edit (`isQuick`) opens with an empty field, so its chips are there to tap again.
    private func changeDraft(_ submission: DraftEditSubmission, isQuick: Bool = false) {
        Motion.animate(Motion.keyboard) { cards.cancelDraftEdit(in: target) }
        Task {
            guard let end = await sends.change(submission), !end.isTaken else { return }
            guard let shown = openCard(submission.edit.ref), shown.canRevise else {
                if !isQuick { cards.strand(submission.words.joined(separator: "\n"), in: target) }
                return
            }
            var edit = submission.edit
            edit.cardVersion = shown.cardVersion
            cards.putBackChange(
                .init(session: submission.session, edit: edit, words: isQuick ? [""] : submission.words), in: target)
        }
    }

    /// His typing, said to the chat; finished even if the app goes away meanwhile.
    private func act(typing isOn: Bool) async {
        guard let chat = into else { return }
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "typing") { awake.end() }
        await messaging.act(.typing(isOn, in: chat))
        awake.end()
    }

    private var isTypingShown: Bool { signals?.typing == true && takes?.typing == true }

    // MARK: Translation

    /// The switch in the field, wherever he writes in a chat whose language he doesn't.
    private var translation: ComposerTranslation? {
        guard isTranslated, draftEdit == nil || handEdit != nil else { return nil }
        return ComposerTranslation(
            language: languageName(language), isOn: Binding(get: { !sendsAsTyped }, set: { sendsAsTyped = !$0 }))
    }

    /// Where the words to translate are, when they are a draft's.
    private var editedWords: ComposerStore<AskAttachment>.Words? {
        guard handEdit != nil else { return nil }
        return .init(
            read: { [cards, target] in cards.draftEditBubbles(in: target) },
            write: { [cards, target] in cards.setDraftEditBubble($0, $1, in: target) })
    }

    /// Over the page: his words, what goes, and what it says back; it goes on his yes there.
    private func openReview() {
        let (indices, reviewed) = (translated, draftEdit?.composerKey)
        isFocused = false
        Motion.animate(Motion.standard) {
            review = TranslationReview(
                his: languageName(hisLanguage), theirs: languageName(language), look: .of(into?.source),
                isDraft: handEdit != nil, indices: indices, bubbles: indices.map { bubbles[$0] },
                count: bubbles.count,
                confirm: { confirmReview(of: reviewed) },
                retry: { translate() },
                edit: {
                    closeReview()
                    isFocused = true
                })
        }
        translate()
    }

    /// Only what the review shows goes. Something moved behind it (a Send given back, the draft gone): he is back at the
    /// field, and nothing went.
    private func confirmReview(of reviewed: String?) {
        guard let shown = review else { return }
        let isAsShown =
            !sendsAsTyped && draftEdit?.composerKey == reviewed && shown.stands(over: bubbles)
        closeReview()
        if isAsShown { go(isTranslated: true) }
    }

    private func closeReview() { Motion.animate(Motion.standard) { review = nil } }

    /// Life's model writes each message as he writes in this chat. When it can't, the phone's own translation stands in
    /// and says so; with neither, the review says why.
    private func translate() {
        guard let into, let language else { return }
        review?.failure = nil
        let his = hisLanguage ?? "en"
        Task {
            let error = await composers.translate(in: target, of: editedWords, into: language) { words in
                let answer = await messaging.translate(words, into: language, in: into)
                guard case .failure = answer else { return answer }
                let from = Locale.Language(identifier: ChatLanguage.detect(words) ?? his)
                let theirs = Locale.Language(identifier: language)
                do {
                    let text = try await OnDeviceTranslation.translate(words, from: from, to: theirs)
                    let back = try await OnDeviceTranslation.translate(
                        text, from: theirs, to: Locale.Language(identifier: his))
                    return .success(
                        TranslatedText(
                            text: text, back: back, differs: "Your iPhone translated this one, so check it."))
                } catch {
                    return answer
                }
            }
            if let error { review?.failure = error.reason }
        }
    }

    private var hisLanguage: String? { owner?.languages?.first }

    private func languageName(_ code: String?) -> String {
        code.flatMap { Locale.current.localizedString(forLanguageCode: $0) } ?? "your language"
    }
    private func reportTyping(_ isOn: Bool) { Task { await act(typing: isOn) } }

    /// TextField identity swaps from draftEdit.ref back to "composer": re-assert focus once mounted.
    private func reassertFocus() {
        Task { @MainActor in isFocused = true }
    }

}
