import LifeConnector
import LifeUI
import SwiftUI
import Translation

/// A chat page's field (§10.5): his words for this chat, kept in its `ComposerStore` slot (they survive tabs, chats,
/// sheets and the page being popped), and over them what this Send needs: the thread-moved banner, Life's suggestions,
/// the translation of what goes, the "via" network on a merged page. Its Send asks a typed card through
/// `MessagingStore.answerSend` and nothing else: never Life's thread. His typing shows in the chat only while his
/// switch for the network and the chat both take it.
struct ChatComposer: View {
    let target: ChatPageTarget
    /// A message's menu is open over the page: Life's suggestions step aside.
    var isMenuOpen = false
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.sendFlight) private var flight
    @FocusState private var isFocused: Bool
    /// His typing in the chat, made once the page shows.
    @State private var typing: ComposerTyping?
    /// A merged page's pick of the chat new sends go through; nil: its newest.
    @State private var via: ChatRef?
    @State private var translationFailure: String?
    /// The languages a failed translation lacks, for its Download; the system's own prompt asks him.
    @State private var missing: (from: Locale.Language, to: Locale.Language)?
    @State private var download: TranslationSession.Configuration?
    /// He turned "Write in … → …" off (or picked Send as typed): his words go as he typed them.
    @State private var sendsAsTyped = false
    /// The phone couldn't translate his words: Send takes them as typed meanwhile.
    @State private var isTranslationLacking = false
    @State private var isBetterWording = false

    private var page: ChatPageStore { life.messaging.page(target) }
    private var sends: ChatSends { life.messaging.sends(target) }
    private var chat: ChatPageChat? { page.read.value?.chat }
    private var owner: ChatList.Owner? { life.messaging.list.read.value?.owner }
    private var slot: ComposerStore<AskAttachment>.Slot { life.composers[target] }
    private var draftEdit: ThreadCards.DraftEdit? { life.asks.draftEdit(in: target) }

    /// The chat a new send goes into: the page's own, or on a merged page the one picked under "via".
    private var into: ChatRef? {
        switch slot.target {
        case .editMessage(_, let own)?: return own
        case .reply(let id)?: return page.messages.first { $0.id == id }?.chat
        case nil: return target.chatRef ?? via ?? chat?.sendVia?.first
        }
    }

    private var takes: ChatTakes? { into.flatMap { chat?.takes(in: $0) } }
    private var signals: ChatSignals? { into.flatMap { chat?.signals(in: $0) } }

    /// The chat's language (§6.3): the most common of their last 30 messages here, else Life's for the chat.
    private var language: String? {
        let theirs = page.messages.reversed().filter { !$0.fromMe && !$0.text.isEmpty }.map(\.text)
        return ChatLanguage.of(theirs: Array(theirs), languages: chat?.languages)
    }

    private var isTranslated: Bool { ChatLanguage.isTranslated(language, owner: owner?.languages) }

    /// Whether what goes is translated now: a translated chat, his switch on, and not an edit he hasn't changed yet.
    private var translates: Bool { isTranslated && !sendsAsTyped && !isEditUnchanged }

    /// Editing one of his messages, its words as they were: nothing to translate until he changes them.
    private var isEditUnchanged: Bool {
        guard case .editMessage(let id, _)? = slot.target else { return false }
        return slot.text == page.messages.first { $0.id == id }?.text
    }

    /// Every bubble he wrote is already in the chat's language: nothing to translate, so no row and Send takes his words.
    /// The one check both use, so they never disagree.
    private var isAllInChatLanguage: Bool {
        guard let language else { return false }
        let written = slot.bubbles.filter { !$0.words.isEmpty }
        return !written.isEmpty
            && written.allSatisfy { bubble in
                bubble.translatedFrom == bubble.words
                    ? bubble.translated == bubble.words && !bubble.isReworded
                    : ChatLanguage.detect(bubble.words).map {
                        ChatLanguage.isSame($0, language)
                    } == true
            }
    }

    private var canSend: Bool { into.map { life.messaging.canSend(in: target, through: $0.source) } ?? false }

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            banner
            if draftEdit == nil, slot.isEmpty, canSend, !isFocused, !isMenuOpen, let suggestions = readySuggestions {
                SuggestionChips(suggestions: suggestions.suggestions.map(\.bubbles)) { pick(suggestions, $0) }
                    .transition(Motion.appears)
            }
            if isTranslated, draftEdit == nil, !isEditUnchanged, !isAllInChatLanguage,
                !slot.text.isEmpty || !slot.rows.isEmpty
            {
                translation.transition(Motion.appears)
            }
            if let sendVia = chat?.sendVia, sendVia.count > 1 { viaPicker(sendVia) }
            field
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
        .motion(Motion.standard, value: sends.movedBy)
        .motion(Motion.standard, value: slot.isEmpty)
        .task(id: translationKey) { await translate() }
        .downloadsTranslation(download) {
            // Asked; the words translate again, downloaded or not.
            download = nil
            await translate()
        }
        .onAppear {
            sends.giveBack = { [life, target] back in
                life.composers[target].giveBack(back, file: AskAttachment.init(returned:))
            }
            if typing == nil {
                let typing = ComposerTyping { isOn in Task { await act(typing: isOn) } }
                typing.isAllowed = isTypingShown
                self.typing = typing
            }
        }
        .onChange(of: isTypingShown, initial: true) { _, isShown in typing?.isAllowed = isShown }
        // Nothing waits on reach: held Sends go back to the field, never asked later on their own.
        .onChange(of: canSend) { _, can in if !can { sends.stopHolding() } }
        .onChange(of: scenePhase) { _, phase in if phase == .background { typing?.stop() } }
        .onChange(of: page.read.value?.draft?.decision) { sends.redrafted() }
        .onChange(of: page.suggestions) { if page.suggestions?.state == .ready { sends.redrafted() } }
        .onDisappear {
            typing?.stop()
            sends.stopHolding()
        }
    }

    // MARK: Over the field

    /// Pair again, the thread moved, or Life's refusal: one line over the field.
    @ViewBuilder private var banner: some View {
        if life.messaging.isUnpairedToSend {
            NoticeLine(
                text: PhoneCopy.pairAgainToSend,
                action: ("Pair again", { door.open(.settings(.phone(.pair))) }))
        } else if let who = sends.movedBy {
            NoticeLine(
                text: sends.redrafting != nil
                    ? "\(who) wrote since this draft. Life is redrafting…"
                    : "\(who) wrote while you were typing. Your text is kept.")
        } else if let refusal = sends.refusal {
            NoticeLine(text: refusal, isFlag: true)
        }
    }

    /// Life's suggestions while they still answer the chat's newest message, and nothing of his is on its way (a Send
    /// here, or Life's draft he just sent): never a chip repeating what just went.
    private var readySuggestions: QuickSuggestions? {
        let newest = page.messages.last
        let isDraftGoing =
            switch page.read.value?.draft.map({ life.state(of: .answer(ref: $0.decision)) }) {
            case .running?, .succeeded?: true
            default: false
            }
        guard let suggestions = page.suggestions,
            suggestions.isShown(newest: newest?.id, isMine: newest?.fromMe == true),
            sends.outgoing.isEmpty, !isDraftGoing
        else { return nil }
        return suggestions
    }

    /// In the composer's glass, tinted with the page so what scrolls under it never shows through as a blob.
    private var translation: some View {
        TranslationRow(
            from: languageName(hisLanguage), to: languageName(language),
            isOn: Binding(get: { !sendsAsTyped }, set: { sendsAsTyped = !$0 }),
            going: Binding(
                get: { slot.bubbles.filter { !$0.words.isEmpty }.compactMap(\.translated) },
                set: { edited in rewordBubbles(edited) }),
            backTranslations: slot.bubbles.filter { !$0.words.isEmpty }.map {
                $0.isReworded ? $0.backTranslation : nil
            },
            isTranslating: slot.bubbles.contains { !$0.words.isEmpty && $0.translatedFrom != $0.words },
            failure: translationFailure,
            fixes: translationFailure == nil ? [] : translationFixes, look: .of(into?.source),
            canBetterWord: !life.isOutOfReach, isBetterWordingBusy: isBetterWording, betterWording: betterWording
        )
        .glassEffect(.overContent, in: .rect(cornerRadius: Metrics.Radius.sheet))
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

    /// "via WhatsApp ▾": the chat new sends go through, newest first; it steers only new sends.
    private func viaPicker(_ chats: [ChatRef]) -> some View {
        Menu {
            Picker("Send via", selection: Binding(get: { into }, set: { via = $0 })) {
                ForEach(chats, id: \.self) { chat in Text(Channel.name(chat.source)).tag(Optional(chat)) }
            }
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                Text("via \(Channel.name(into?.source))").font(.metaStrong)
                Glyph(.fold, size: 12).rotationEffect(.degrees(180))
            }
            .foregroundStyle(Palette.muted)
            .frame(minHeight: Metrics.tapTarget)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: The field

    private var field: some View {
        AskField(
            owner: .chat(target), text: text, attachments: attachments, canAttach: takes?.file == true,
            isWorking: false, isFocused: $isFocused,
            contextPrompt: into.map { "Message \(chat?.name ?? "") on \(Channel.name($0.source))" },
            draftEdit: draftEdit,
            draftRows: Binding(
                get: { draftEdit != nil ? life.asks.draftEditRows(in: target) : slot.rows },
                set: { rows in
                    if draftEdit != nil {
                        rows.enumerated().forEach { life.asks.setDraftEditRow($0, $1, in: target) }
                    } else {
                        life.composers[target].rows = rows
                    }
                }),
            send: send, stop: {}, cancelDraftEdit: { life.asks.cancelDraftEdit(in: target) },
            messageTarget: messageTarget, cancelMessageTarget: cancelMessageTarget,
            isSendReady: canSend && (draftEdit != nil || card != nil)
        )
        .sendFlightSource(flight ?? SendFlight())
        .accessibilityIdentifier(AID.chatComposer)
    }

    /// The message his Send replies to or edits, over the field.
    private var messageTarget: FieldBar.Kind? {
        switch slot.target {
        case .reply(let id)?:
            let message = page.messages.first { $0.id == id }
            let words = message.map {
                $0.text.isEmpty ? $0.files.first.map { ChatPage.word(of: $0.kind) } ?? "" : $0.text
            }
            let who = message.map { $0.fromMe ? "You" : $0.sender?.name ?? chat?.name ?? "" }
            return .replying(to: who ?? "", quote: words ?? "")
        case .editMessage(let id, _)?:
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
            get: { draftEdit != nil ? life.asks.draftEditWords(in: target) : slot.text },
            set: { words in
                if draftEdit != nil { return life.asks.setDraftEditWords(words, in: target) }
                var slot = life.composers[target]
                if slot.isEmpty, !words.isEmpty, let into { slot.seenUpTo = page.newest(in: into) }
                slot.text = words
                life.composers[target] = slot
                typing?.changed(to: words)
            })
    }

    private var attachments: Binding<[AskAttachment]> {
        Binding(get: { life.composers[target].attachments }, set: { life.composers[target].attachments = $0 })
    }

    /// What Send would ask now; nil while it may not go (nothing, a file still uploading, a bubble translating).
    private var card: TypedCard? {
        let files = slot.attachments.compactMap(\.sent)
        guard let into, files.count == slot.attachments.count else { return nil }
        return slot.typedCard(
            into: into, isTranslated: translates && !isTranslationLacking && !isAllInChatLanguage, files: files,
            newest: page.newest(in: into))
    }

    // MARK: Acts

    private func send() {
        typing?.stop()
        if let submission = life.asks.captureDraftEditSubmission(in: target) {
            return sendDraft(submission)
        }
        guard let card else { return }
        let id = UUID()
        // An edit lands on its own bubble (`ChatSends.edits`), never a new one: no flight.
        if card.draft.replacesMessage == nil { flight?.launch(entryID: id) }
        life.composers[target].clear()
        Task { await sends.send(card, id: id) }
    }

    /// An agent's draft he opened here: as drafted, its card answered; changed, one edit then Send on the copy it
    /// returned (blocked by a new message, `ChatSends.answerDraft` gives what he changed back as his own draft).
    private func sendDraft(_ submission: ThreadCards.DraftEditSubmission) {
        guard submission.isComplete else { return }
        let ref = submission.edit.ref
        let option = page.read.value?.draft.flatMap { $0.decision == ref ? $0.sendOption : nil } ?? TypedCard.send
        let isChanged =
            if case .byHand(let original) = submission.edit.kind { original != submission.words } else { true }
        if !isChanged { life.asks.cancelDraftEdit(in: target) }
        Task {
            let end = await sends.answerDraft(
                isChanged
                    ? .editThenSend(submission, option: option)
                    : .card(
                        AnswerRequest(ref: ref, options: [option], cardVersion: submission.edit.cardVersion)),
                ref: ref)
            if end == .outOfReach, !isChanged {
                // Nothing went: his draft opens here again, as it was.
                life.asks.beginDraftEdit(submission.edit, in: target)
            }
        }
    }

    /// A suggestion into the field as editable bubbles, seen up to the message it answers; not his typing.
    private func pick(_ suggestions: QuickSuggestions, _ i: Int) {
        let slot = ComposerStore<AskAttachment>.Slot(
            suggestion: suggestions.suggestions[i], seenUpTo: suggestions.forMessage)
        typing?.load(slot.text)
        life.composers[target] = slot
        isFocused = true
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
        return [language ?? ""] + slot.bubbles.map { "\($0.words)|\($0.isReworded && $0.backTranslation == nil)" }
    }

    /// Each bubble whose words changed, into the chat's language on the phone; each reworded one, back into his.
    /// Words he already wrote in the chat's language go as typed, never asked of Translation.
    private func translate() async {
        guard translates, let language else { return }
        try? await Task.sleep(for: .milliseconds(350))
        guard !Task.isCancelled else { return }
        let to = Locale.Language(identifier: language)
        let his = Locale.Language(identifier: hisLanguage ?? "en")
        (translationFailure, missing, isTranslationLacking) = (nil, nil, false)
        for bubble in slot.bubbles where !bubble.words.isEmpty {
            let source = ChatLanguage.detect(bubble.words)
            do {
                if bubble.translatedFrom != bubble.words, let source, ChatLanguage.isSame(source, language) {
                    update(bubble) {
                        $0.translated = bubble.words; $0.translatedFrom = bubble.words; $0.isReworded = false
                    }
                } else if bubble.translatedFrom != bubble.words {
                    let from = source.map { Locale.Language(identifier: $0) } ?? his
                    missing = (from, to)
                    let made = try await OnDeviceTranslation.translate(bubble.words, from: from, to: to)
                    update(bubble) {
                        $0.translated = made; $0.translatedFrom = bubble.words; $0.isReworded = false
                    }
                } else if bubble.isReworded, bubble.backTranslation == nil, let translated = bubble.translated {
                    missing = (to, his)
                    let back = try await OnDeviceTranslation.translate(translated, from: to, to: his)
                    update(bubble) { $0.backTranslation = back }
                }
            } catch {
                let name = languageName(missing?.to.languageCode?.identifier)
                translationFailure = "\(name) isn’t downloaded on this iPhone. Send goes as you typed it."
                isTranslationLacking = true
                return
            }
        }
        missing = nil
    }

    /// He changed what goes: kept exactly, and said back in his language before it may go.
    private func rewordBubbles(_ edited: [String]) {
        var slot = life.composers[target]
        var i = 0
        for j in slot.bubbles.indices where !slot.bubbles[j].words.isEmpty && slot.bubbles[j].translated != nil {
            if i < edited.count, edited[i] != slot.bubbles[j].translated {
                slot.bubbles[j].translated = edited[i]
                (slot.bubbles[j].isReworded, slot.bubbles[j].backTranslation) = (true, nil)
            }
            i += 1
        }
        life.composers[target] = slot
    }

    /// "Better wording": each bubble from his provider, as he writes in this chat.
    private func betterWording() {
        guard let into, let language else { return }
        isBetterWording = true
        Task {
            defer { isBetterWording = false }
            for bubble in slot.bubbles where !bubble.words.isEmpty {
                switch await life.messaging.betterWording(bubble.words, into: language, in: into) {
                case .success(let better):
                    update(bubble) {
                        $0.translated = better; $0.translatedFrom = bubble.words; $0.isReworded = true;
                        $0.backTranslation = nil
                    }
                case .failure(let error):
                    translationFailure = "No better wording: \(error.reason)"
                    return
                }
            }
        }
    }

    /// Changes the bubble still holding `bubble`'s words; nothing once he changed them since.
    private func update(_ bubble: ComposerBubble, _ change: (inout ComposerBubble) -> Void) {
        guard let i = life.composers[target].bubbles.firstIndex(where: { $0.words == bubble.words }) else { return }
        change(&life.composers[target].bubbles[i])
    }

    private var hisLanguage: String? { owner?.languages?.first }

    private func languageName(_ code: String?) -> String {
        code.flatMap { Locale.current.localizedString(forLanguageCode: $0) } ?? "your language"
    }
}

/// One line over a chat's field: what happened to his last Send, in a glass capsule, with its one act when it has one.
private struct NoticeLine: View {
    let text: String
    var isFlag = false
    var action: (String, () -> Void)?

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text(text).font(.meta).foregroundStyle(isFlag ? Palette.flag : Palette.fg)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let (title, act) = action { QuietChip(title, action: act).fixedSize() }
        }
        .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.s)
        .glassEffect(.regular, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .transition(Motion.appears)
        .accessibilityElement(children: .combine)
    }
}
