import LifeMessaging
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI
import Translation

/// A chat page's field (§10.5): his words for this chat, kept in its `ComposerStore` slot (they survive tabs, chats,
/// sheets and the page being popped), and over them what this Send needs: the thread-moved banner, the translation of
/// what goes, the "via" network on a merged page. Its Send asks a typed card through `MessagingStore.answerSend` and
/// nothing else: never Life's thread. His typing shows in the chat only while his switch for the network and the chat
/// both take it.
struct ChatComposer: View {
    let target: ChatPageTarget
    /// A message's menu is open over the page: floating controls over the composer step aside.
    var isMenuOpen = false
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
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
    private var isBetterWording: Bool { life.composers.rewording.contains(target) }

    private var page: ChatPageStore { life.messaging.page(target) }
    private var sends: ChatSends { life.messaging.sends(target) }
    private var chat: ChatPageChat? { page.read.value?.chat }
    private var owner: ChatList.Owner? { life.messaging.list.read.value?.owner }
    private var slot: ComposerStore<AskAttachment>.Slot { life.composers[target] }
    private var draftEdit: DraftEdit? { life.cards.draftEdit(in: target) }

    /// The chat a new send goes into: the page's own, or on a merged page the one picked under "via".
    private var into: ChatRef? {
        switch slot.target {
        case .editMessage(_, let own): return own
        case .reply(let id): return page.messages.first { $0.id == id }?.chat
        case nil: return target.chatRef ?? via ?? chat?.sendVia?.first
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
    private var draftRevision: String {
        page.drafts.map { "\($0.requestForOwner):\($0.cardVersion)" }.joined(separator: ",")
    }
    /// The option that sends the draft `ref` of this page (`DraftAnswers`, by its role); nil: it can't be sent.
    private func sendOption(of ref: String) -> String? {
        page.draftCard(ref).flatMap { DraftAnswers(options: $0.options).send?.id }
    }
    private var activeDraftSendOption: String? { draftEdit.flatMap { sendOption(of: $0.ref) } }
    private var isDraftEditSendReady: Bool {
        guard let submission = life.cards.captureDraftEditSubmission(in: target) else { return false }
        // A change sends nothing: Life alone.
        let reachable: Bool =
            submission.edit.isByHand && activeDraftSendOption != nil
            ? life.messaging.canSendDraftEdit(submission.edit.ref, in: target) : !life.isOutOfReach
        return reachable && submission.isComplete && !sends.answeringDrafts.contains(submission.edit.ref)
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            reviseDraftRow
            draftReplyRow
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
        .motion(Motion.standard, value: isDraftingReply)
        .motion(Motion.standard, value: revisableDraft?.requestForOwner)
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
                let typing = ComposerTyping { reportTyping($0) }
                typing.isAllowed = isTypingShown
                self.typing = typing
            }
        }
        .onChange(of: isTypingShown, initial: true) { _, isShown in typing?.isAllowed = isShown }
        // Nothing waits on reach: held Sends go back to the field, never asked later on their own.
        .onChange(of: canSend) { _, can in if !can { sends.stopHolding() } }
        .onChange(of: scenePhase) { _, phase in if phase == .background { typing?.stop() } }
        .onChange(of: via) { _, _ in sends.clearRefusal() }
        .onChange(of: draftEdit) { old, edit in
            sends.clearRefusal()
            if edit != nil {
                isFocused = true
            } else if old != nil {
                isFocused = false
            }
        }
        .onChange(of: draftRevision) {
            if !page.drafts.isEmpty { page.draftAskID = nil }
            sends.redrafted(page.drafts)
            guard page.read.value != nil,
                let submission = life.cards.captureDraftEditSubmission(in: target),
                !sends.answeringDrafts.contains(submission.edit.ref)
            else { return }
            // His edit stands while its card is on the page at the version he opened.
            let shown: LifeWire.ChatPage.DraftCard? = page.draftCard(submission.edit.ref)
            guard shown?.cardVersion != submission.edit.cardVersion else { return }
            // What to change stays his while the draft he sees moves: it names the version now on screen.
            if !submission.edit.isByHand, let shown, shown.canRevise {
                let edit = submission.edit
                life.cards.beginDraftEdit(
                    .init(
                        ref: edit.ref, title: edit.title, matter: edit.matter, kind: .byWords,
                        cardVersion: shown.cardVersion),
                    in: target)
                life.cards.setDraftEditWords(submission.words.first ?? "", in: target)
                return
            }
            life.cards.cancelDraftEdit(in: target)
            if submission.edit.isByHand, submission.hasHandEditChanges {
                life.composers[target].giveBack(
                    [ReturnedSend(bubbles: submission.words.map { ComposerBubble(words: $0) })],
                    file: AskAttachment.init(returned:))
            }
        }
        .onChange(of: page.messages.last?.id) {
            if !isDraftingReply { page.draftAskID = nil }
        }
        .onDisappear {
            typing?.stop()
            sends.stopHolding()
        }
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
        if let failure = draftAskFailure {
            let copy = ChatSends.humanizeRefusal(failure, recipient: nil)
            return PendantNotice(
                id: Self.draftAskNoticeID,
                tone: .warning,
                title: copy.title,
                subtitle: copy.subtitle,
                dismiss: { page.draftAskID = nil }
            )
        }
        return nil
    }

    private var revisableDraft: LifeWire.ChatPage.DraftCard? {
        page.drafts.first(where: \.canRevise)
    }

    /// One-tap glass pill above the composer when a Life draft is waiting on this chat so telling Life what to change
    /// is never confused with messaging the contact directly. Carries over any text already typed/dictated.
    @ViewBuilder private var reviseDraftRow: some View {
        if draftEdit == nil, !isMenuOpen, let draft = revisableDraft {
            HStack(spacing: Metrics.Spacing.s) {
                Spacer(minLength: 0)
                Button {
                    reviseDraft(draft)
                } label: {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Glyph(.sparkle, size: 13)
                        Text("Revise draft with Life").font(.heading)
                    }
                    .foregroundStyle(
                        Palette.fg.opacity(life.isOutOfReach ? Metrics.Opacity.dim : Metrics.Opacity.notSent)
                    )
                    .padding(.horizontal, Metrics.Spacing.m)
                    .frame(minHeight: Metrics.chip)
                    .glassEffect(.bar, in: .rect(cornerRadius: Metrics.Radius.pill))
                    .frame(minHeight: Metrics.tapTarget)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(life.isOutOfReach)
            }
            .transition(Motion.appears)
        }
    }

    private func reviseDraft(_ draft: LifeWire.ChatPage.DraftCard) {
        let existing = slot.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !existing.isEmpty {
            var updated = life.composers[target]
            updated.text = ""
            life.composers[target] = updated
        }
        sends.clearRefusal()
        life.cards.beginDraftEdit(
            .init(
                ref: draft.requestForOwner,
                title: draft.title ?? "Draft",
                matter: draft.matter,
                kind: .byWords,
                cardVersion: draft.cardVersion),
            in: target)
        if !existing.isEmpty {
            life.cards.setDraftEditWords(existing, in: target)
        }
    }

    private var draftReplyChat: ChatRef? {
        DraftReplyAsk.chatRef(
            target: target, newest: page.messages.last, hasLater: page.hasLater,
            hasDraft: !page.drafts.isEmpty, hasOutgoing: !sends.outgoing.isEmpty)
    }

    private var draftAskEntry: ThreadEntry? {
        guard let chat = draftReplyChat else { return nil }
        if let id = page.draftAskID, let entry = life.thread.entries.first(where: { $0.id == id }) {
            return entry
        }
        let openRef = chat.description
        return life.thread.entries.last { entry in
            entry.words == DraftReplyAsk.words
                && entry.screen?.tab == DraftReplyAsk.tab
                && entry.screen?.open == openRef
                && (entry.phase == .sending || entry.phase == .waiting)
        }
    }

    private var isDraftingReply: Bool {
        guard let entry = draftAskEntry else { return false }
        if entry.phase == .sending || entry.phase == .waiting { return true }
        return entry.handed?.contains { $0.running == true } == true
    }

    private var draftAskFailure: String? {
        guard let entry = draftAskEntry, entry.phase == .failed else { return nil }
        return entry.failure
    }

    /// One quiet control over the composer when no agent draft is open, whoever wrote last:
    /// taps send an ordinary Ask Life turn for this chat and show live ask progress while under way.
    @ViewBuilder private var draftReplyRow: some View {
        if draftEdit == nil, slot.isEmpty, !isFocused, !isMenuOpen, let chat = draftReplyChat {
            if isDraftingReply, let entry = draftAskEntry {
                draftReplyProgress(for: entry)
                    .padding(.horizontal, Metrics.Spacing.m)
                    .frame(minHeight: Metrics.chip)
                    .glassEffect(.bar, in: .rect(cornerRadius: Metrics.Radius.pill))
                    .frame(minHeight: Metrics.tapTarget)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .transition(Motion.appears)
            } else {
                Button {
                    draftReply(for: chat)
                } label: {
                    Text(DraftReplyAsk.words)
                        .font(.heading)
                        .foregroundStyle(
                            Palette.fg.opacity(life.isOutOfReach ? Metrics.Opacity.dim : Metrics.Opacity.notSent)
                        )
                        .padding(.horizontal, Metrics.Spacing.m)
                        .frame(minHeight: Metrics.chip)
                        .glassEffect(.bar.interactive(), in: .rect(cornerRadius: Metrics.Radius.pill))
                        .frame(minHeight: Metrics.tapTarget)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(life.isOutOfReach)
                .frame(maxWidth: .infinity, alignment: .trailing)
                .transition(.asymmetric(insertion: Motion.appears, removal: .identity))
            }
        }
    }

    @ViewBuilder private func draftReplyProgress(for entry: ThreadEntry) -> some View {
        if let live = life.thread.live[entry.id] {
            if let step = live.step {
                StepsLine(verb: step.verb, what: step.what)
            } else {
                StepsLine(stage: live.stage)
            }
        } else if entry.phase == .waiting {
            StepsLine(stage: .queued)
        } else if let work = entry.handed?.first(where: { $0.running == true }) {
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small).foregroundStyle(Palette.muted)
                ShimmerText(text: Text(work.title)).font(.line)
            }
        } else {
            StepsLine(stage: .thinking)
        }
    }

    private func draftReply(for chat: ChatRef) {
        guard !isDraftingReply else { return }
        page.draftAskID = life.thread.ask(DraftReplyAsk.words, screen: DraftReplyAsk.screen(for: chat))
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
            isUnavailable: isTranslationLacking,
            failure: translationFailure,
            fixes: isTranslationLacking ? translationFixes : [], look: .of(into?.source),
            canBetterWord: !life.isOutOfReach, isBetterWordingBusy: isBetterWording, betterWording: betterWording
        )
        .glassEffect(.bar, in: .rect(cornerRadius: Metrics.Radius.sheet))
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
                ForEach(chats, id: \.self) { chat in Text(NetworkName.name(chat.source)).tag(Optional(chat)) }
            }
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                Text("via \(NetworkName.name(into?.source))").font(.metaStrong)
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
            owner: .chat(target), text: text, attachments: attachments, chat: into,
            canAttach: takes?.file == true, isWorking: false, isFocused: $isFocused,
            contextPrompt: composerPrompt,
            pendantNotice: composerNotice,
            draftEdit: draftEdit,
            draftRows: Binding(
                get: { draftEdit != nil ? life.cards.draftEditRows(in: target) : slot.rows },
                set: { rows in
                    if draftEdit != nil {
                        rows.enumerated().forEach { life.cards.setDraftEditRow($0, $1, in: target) }
                    } else {
                        life.composers[target].rows = rows
                    }
                }),
            send: { completed in
                guard text.wrappedValue == completed else { return }
                send()
            }, stop: {},
            cancelDraftEdit: {
                isFocused = false
                life.cards.cancelDraftEdit(in: target)
            },
            messageTarget: messageTarget, cancelMessageTarget: cancelMessageTarget,
            isSendReady: draftEdit != nil
                ? isDraftEditSendReady
                : (canSend && card.map { $0.editedMessage != nil || $0.seenUpTo != nil } == true)
        )
        .accessibilityIdentifier(AID.chatComposer)
    }

    /// Short, non-truncating placeholder for the chat composer: explicitly says "directly…" when a Life draft is
    /// waiting on screen so it is never confused with revising the draft.
    private var composerPrompt: String {
        let hasOpenDraft = !page.drafts.isEmpty
        if let sendVia = chat?.sendVia, sendVia.count > 1, let into {
            let network = NetworkName.name(into.source)
            return hasOpenDraft ? "Message on \(network) directly…" : "Message on \(network)"
        }
        let firstName = recipientFirstName
        if hasOpenDraft {
            if let source = into?.source {
                let network = NetworkName.name(source)
                return firstName.isEmpty
                    ? "Message on \(network) directly…" : "Message \(firstName) on \(network) directly…"
            }
            return firstName.isEmpty ? "Message directly…" : "Message \(firstName) directly…"
        }
        return firstName.isEmpty ? "Message" : "Message \(firstName)"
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
            into: into, isTranslated: translates && !isTranslationLacking && !isAllInChatLanguage, files: files,
            newest: page.newest(in: into))
    }

    // MARK: Acts

    private func send() {
        typing?.stop()
        if let submission = life.cards.captureDraftEditSubmission(in: target) {
            sendDraft(submission)
            return
        }
        guard let card, card.editedMessage != nil || card.seenUpTo != nil else { return }
        life.composers[target].clear()
        Task { await sends.send(card) }
    }

    /// An agent's draft he opened here: as drafted, its card answered; changed, one edit then Send on the copy it
    /// returned (or edit-only when the draft has no outgoing option). If a new message or stale version blocks it,
    /// keep his edited words as his own draft and release any held matter.
    private func sendDraft(_ submission: DraftEditSubmission) {
        guard submission.isComplete else { return }
        if !submission.edit.isByHand {
            changeDraft(submission)
            return
        }
        let ref = submission.edit.ref
        let sendOption: String? = sendOption(of: ref)
        let isChanged: Bool = submission.hasHandEditChanges
        guard let option = sendOption else {
            if !isChanged {
                life.cards.cancelDraftEdit(in: target)
                return
            }
            Task {
                let end: ChatAnswerEnd = await sends.answerDraft(.editOnly(submission), ref: ref)
                if case .notAsked = end, life.cards.draftEdit(in: target) == nil {
                    life.composers[target].giveBack(
                        [ReturnedSend(bubbles: submission.words.map { ComposerBubble(words: $0) })],
                        file: AskAttachment.init(returned:))
                    if let matter = submission.edit.matter { await life.cards.handBackMatter(matter) }
                }
            }
            return
        }
        if !isChanged { life.cards.cancelDraftEdit(in: target) }
        let shown: LifeWire.ChatPage.DraftCard? = page.draftCard(ref)
        Task {
            let end = await sends.answerDraft(
                isChanged
                    ? .editThenSend(submission, option: option)
                    : .card(
                        AnswerRequest(ref: ref, options: [option], cardVersion: submission.edit.cardVersion)),
                ref: ref, shown: shown)
            if end == .outOfReach, !isChanged {
                // Nothing went: his draft opens here again, as it was.
                life.cards.beginDraftEdit(submission.edit, in: target)
            } else if case .notAsked = end, isChanged, life.cards.draftEdit(in: target) == nil {
                life.composers[target].giveBack(
                    [ReturnedSend(bubbles: submission.words.map { ComposerBubble(words: $0) })],
                    file: AskAttachment.init(returned:))
                if let matter = submission.edit.matter { await life.cards.handBackMatter(matter) }
            }
        }
    }

    /// "Change something…" sent: its words revise the draft's own card (`answer_request_for_owner` `revise`), never Ask
    /// Life. Not taken (out of reach, refused, the card edited since), his words open here again on the card as the page
    /// shows it now, Life's refusal over the field (`sends.refusal`); with the card gone, nothing is left to change.
    private func changeDraft(_ submission: DraftEditSubmission) {
        life.cards.cancelDraftEdit(in: target)
        Task {
            guard let end = await sends.change(submission), !end.isTaken,
                let shown = page.draftCard(submission.edit.ref), shown.canRevise,
                life.cards.draftEdit(in: target) == nil
            else { return }
            let edit = submission.edit
            life.cards.beginDraftEdit(
                .init(
                    ref: edit.ref, title: edit.title, matter: edit.matter, kind: .byWords,
                    cardVersion: shown.cardVersion),
                in: target)
            life.cards.setDraftEditWords(submission.words.first ?? "", in: target)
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
        return [language ?? ""] + slot.bubbles.map { "\($0.words)|\($0.isReworded && $0.backTranslation == nil)" }
    }

    /// Each bubble whose words changed, into the chat's language on the phone; each reworded one, back into his.
    /// Words he already wrote in the chat's language go as typed, never asked of Translation.
    private func translate() async {
        guard translates, let language else { return }
        (translationFailure, missing, isTranslationLacking) = (nil, nil, false)
        let issue = await life.composers.translate(in: target, into: language, his: hisLanguage ?? "en") {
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
        if !isTranslationLacking { translationFailure = nil }
        Task {
            let error = await life.composers.betterWording(in: target) { words in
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
