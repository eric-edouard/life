import LifeOnboarding
import LifeReadState
import LifeThreadState
import LifeTransport
import LifeWire
import LifeUI
import Sharing
import SwiftUI
import UIKit

extension EnvironmentValues {
    /// Puts words in the persistent `AskField` and focuses it: his question to edit and send again, or the words he
    /// selected to ask about; or opens the field's reply bar on an answer (set by `RootView`).
    @Entry var fillAsk: FillAskActions?
}

/// Keep the action identity stable for every answer in the thread. Only the callbacks
/// change when the root updates for focus, keyboard insets or the next send.
@MainActor final class FillAskActions {
    fileprivate var actions: FillAsk?
    func callAsFunction(_ words: String) { actions?.fill(words) }
    func answer(_ entry: ThreadEntry, _ question: Int) { actions?.answer(entry, question) }
    func reply(_ entry: ThreadEntry, _ picture: (@MainActor () async throws -> AskAttachment)?) async {
        await actions?.reply(entry, picture)
    }
}

struct ProvideFillAsk: ViewModifier {
    let actions: FillAsk
    @State private var relay = FillAskActions()

    func body(content: Content) -> some View {
        relay.actions = actions
        return content.environment(\.fillAsk, relay)
    }
}

struct FillAsk {
    let fill: @MainActor (String) -> Void
    /// His next words reply to this answer, with the picture of its visual he replied to, made at his tap; the words
    /// already in the field stay.
    let reply: @MainActor (ThreadEntry, (@MainActor () async throws -> AskAttachment)?) async -> Void
    /// His next words answer that question of the answer.
    let answer: @MainActor (ThreadEntry, Int) -> Void
}

extension ComposerOwner {
    /// Life's field's owner, from Life's pages only (never Messaging's).
    @MainActor static func current(
        door: OutsideThreadDoor, cards: ThreadRequests, matters: ReadStore<Matter>, people: ReadStore<PersonNow>
    ) -> Self {
        guard let top = door.topField else { return .thread }
        switch top {
        case .ask(let presentation):
            let resolvedRef: String? =
                switch presentation.kind {
                case .ref(let id, _, _), .evidence(let id, _, _): id
                default: cards.openedAsk(for: presentation.id)
                }
            if let naming = cards.naming, resolvedRef == naming { return .naming(naming) }
            if case .voices = presentation.kind, cards.openedAsk(for: presentation.id) == nil {
                return .voices(presentation.id)
            }
            if cards.isOpenedAskSettled(id: presentation.id) { return .settled(presentation.id) }
            return .ask(presentation.id, ref: cards.openedAsk(for: presentation.id))
        case .matter(let presentation):
            return .matter(presentation.id, resolved: matters[presentation.matterId].value != nil)
        case .profile(let presentation):
            return .profile(presentation.id, resolved: people[presentation.ref].value != nil)
        default: return .thread
        }
    }

    /// Stable destination identifier for crash-safe dictation recovery, isolating Ask Life, overlays, and each chat.
    /// Nil for owners that never write dictation recovery audio to disk.
    var recoveryTargetKey: String? {
        guard keepsDictationRecovery else { return nil }
        switch self {
        case .thread: return "composer:thread"
        case .ask(let id, ref: let ref): return "composer:ask:\(ref ?? id.uuidString)"
        case .voices(let id): return "composer:voices:\(id.uuidString)"
        case .settled(let id): return "composer:settled:\(id.uuidString)"
        case .matter(let id, _): return "composer:matter:\(id.uuidString)"
        case .profile(let id, _): return "composer:profile:\(id.uuidString)"
        case .naming(let id): return "composer:naming:\(id)"
        case .chat(let target):
            switch target {
            case .chat(let chat): return "composer:chat:\(chat.description)"
            case .person(let person): return "composer:person:\(person)"
            }
        case .pluginChat: return nil
        }
    }
}

/// The one persistent field at the bottom of the app (chat, Ask, Matter, Profile): type, or hold the microphone to
/// talk, then send. Adapts its placeholder to the open overlay, or joins a bar above the field when hand-editing a
/// draft. While Life answers it stays open: empty, it keeps the microphone beside Stop; with words, Send, which
/// steers the answer under way (Life takes words sent mid-answer into that turn; the phone never holds them back).
struct AskField: View {
    /// What this field speaks to, from its placement: Life's field passes `ComposerOwner.current`, a chat page's
    /// field its fixed `.chat`, so no owner is computed across tabs.
    let owner: ComposerOwner
    @Binding var text: String
    /// Photos and files going with his next ask, shown in the tray over the words; a chat page's field binds its
    /// `ComposerStore` slot, so an upload ending after he left the page still lands there.
    @Binding var attachments: [AskAttachment]
    /// The chat a chat page's files go into, which says what it can't take before they upload.
    var chat: ChatRef?
    /// The network his words go on, or the one of the draft he changes: Send's colour, the edit's outline.
    var look: ChatLook?
    /// Whether this send takes files: not his words into a matter's conversation, which takes words only.
    var canAttach = true
    /// Whether the attach menu offers "Current screen".
    var canCaptureScreen = true
    /// True uploads picked files to Life immediately; false marks them ready locally to send with the message.
    var uploadsAttachments = true
    /// Extra reset token to cancel in-flight dictation (e.g. after deleting a side chat).
    var resetSuffix = ""
    /// The main chat's field, in front of everything: it takes what he shared from another app.
    var canTakeShares = false
    /// Set once to start listening with no tap; the composer takes it back as it starts.
    var startsTalking: Binding<Bool>?
    let isWorking: Bool
    var isFocused: FocusState<Bool>.Binding
    /// Context-aware placeholder when an Ask, Matter, or Profile overlay is open.
    var contextPrompt: String?
    /// The placeholder as VoiceOver says it, when the screen alone says what it is about.
    var spokenPrompt: String?
    /// Predicted follow-up prompt offered when the main Life thread composer is empty and idle.
    var promptSuggestion: String?
    /// Active pendant wake-word request shown inside the composer pill while listening or confirming.
    var pendant: PendantComposer? = nil
    /// Dismissible pendant/wake notice shown inside `ComposerErrorCard`.
    var pendantNotice: PendantNotice? = nil
    /// Active hand-edit of a draft in the same persistent field.
    var draftEdit: DraftEdit?
    /// Messages of his that did not go, before the field's own words: one row each above it.
    var givenBack: Binding<[String]>?
    let send: (String, MainSessionRequest.Input) -> Void
    /// Optional long-press Queue handler while the main session is working.
    var onQueue: ((String, MainSessionRequest.Input) -> Void)? = nil
    let stop: () -> Void
    var cancelDraftEdit: () -> Void = {}
    /// The message or answer his Send replies to or edits (a draft edit takes the bar first).
    var messageTarget: FieldBar.Kind?
    var cancelMessageTarget: () -> Void = {}
    /// False while what Send would send may not go yet (a chat's bubble still translating, too many bubbles): muted.
    var isSendReady = true
    /// A merged chat's network, on Send.
    var network: ComposerNetwork?
    /// A chat's sparkle, in Send's slot while the field is empty.
    var sparkle: ComposerSparkle?
    /// Live voice on Life's own thread field; nil everywhere else.
    var liveVoice: ComposerLiveVoice? = nil
    /// Active live voice session for Life's thread field; nil everywhere else.
    var liveVoiceSession: LiveVoiceSession? = nil
    /// A translated chat's switch, inside the field.
    var translation: ComposerTranslation?
    /// His Send opens the review of its translation first.
    var reviewsFirst = false
    /// A tap on one of the open draft's quick edits ("Shorter"), shown as chips while he says what to change.
    var pickQuickEdit: (String) -> Void = { _ in /* no draft, no chips */ }
    /// Shared dictation run for Life's stack; nil on chat pages so each chat keeps its own isolated run.
    var dictationRun: FieldDictationRun?
    /// What a chat's Send stands for while his dictation is written (`Dictating.sendStake`).
    var sendStake: (@MainActor () -> String?)?
    var onDictating: ((Bool) -> Void)?

    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(LifeThread.self) private var thread
    @Environment(Toasts.self) private var toasts
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<Matter>.self) private var matters
    @Environment(ReadStore<PersonNow>.self) private var people
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var frozenLiveBar = FrozenLiveBar()
    /// Hidden is not enough: closed but still there, the bar stays readable to VoiceOver.
    @State private var isLiveBarClosing = false
    private var isAttaching: Bool { canAttach && draftEdit == nil }

    private var act: SendKey.Act {
        if reviewsFirst { return .review }
        return draftEdit.map { $0.isByHand ? .save : ($0.isAnsweringCard ? .send : .askLife) } ?? .send
    }
    /// What he writes about in the draft or card answer: one of its messages, what to change, or which option.
    private var draftKey: String? { draftEdit?.composerKey }

    private var prompt: String {
        if liveVoiceSession?.isOpen == true, draftEdit == nil {
            return "Type while you talk"
        }
        switch draftEdit?.kind {
        case .byHand: return "Your message"
        case .byWords:
            return dynamicTypeSize.isAccessibilitySize ? "What to change?" : "What should Life change?"
        case .toWrite: return "What should it be about?"
        case .answeringCard: return "What should Life know?"
        case nil: break
        }
        if owner == .thread, contextPrompt == nil, messageTarget == nil,
            let offTitle = MainSessionPillPresentation.offTitle(settings.value)
        {
            return offTitle
        }
        return contextPrompt
            ?? (dynamicTypeSize.isAccessibilitySize ? PhoneCopy.askLifeShort : "Ask Life or hold to talk")
    }

    private var canOfferPromptSuggestion: Bool {
        owner == .thread && draftEdit == nil && messageTarget == nil && contextPrompt == nil && !isWorking
            && MainSessionPillPresentation.offTitle(settings.value) == nil
    }

    /// Single unified animation key for all `AskField` chrome banners & attachments above `AskComposer`.
    private struct ChromeMotionState: Equatable {
        let isLiveVoiceOpen: Bool
        let hasDraftEdit: Bool
        let messageTarget: FieldBar.Kind?
        let givenBackCount: Int
        let pendantNoticeID: UUID?
        let attachmentIDs: [UUID]
    }

    private var chromeMotionState: ChromeMotionState {
        ChromeMotionState(
            isLiveVoiceOpen: liveVoiceSession?.isOpen == true,
            // Lay out the answer bar at its final height before the keyboard starts its single reveal.
            hasDraftEdit: draftEdit != nil && draftEdit?.isAnsweringCard != true,
            messageTarget: messageTarget,
            givenBackCount: givenBack?.wrappedValue.count ?? 0,
            pendantNoticeID: pendantNotice?.id,
            attachmentIDs: isAttaching ? attachments.map(\.id) : []
        )
    }

    private var isDraftEditBusy: Bool {
        guard let ref = draftEdit?.ref else { return false }
        return life.state(of: .answer(ref: ref)).isRunning
    }

    var body: some View {
        ComposerGlass(
            isOverWords: liveVoiceSession?.isOpen == true,
            outline: draftEdit?.isAnsweringCard == false ? look?.accent : nil
        ) {
            if let session = liveVoiceSession {
                let isLiveOpen = session.isOpen
                LiveVoiceBarReveal(progress: isLiveOpen ? 1 : 0) {
                    if isLiveOpen || isLiveBarClosing {
                        LiveVoiceBar(
                            speaker: isLiveOpen ? session.speaker : frozenLiveBar.speaker,
                            speaking: isLiveOpen ? session.speaking : .idle,
                            words: isLiveOpen ? session.shownWords : frozenLiveBar.words,
                            restingWords: isLiveOpen ? session.restingWords : frozenLiveBar.restingWords,
                            level: isLiveOpen ? session.level : 0,
                            isMuted: isLiveOpen ? session.isMuted : frozenLiveBar.isMuted,
                            isOpen: isLiveOpen,
                            openSettings: { door.openSettings(.liveVoice, zoom: .system) },
                            toggleMute: { session.toggleMute() },
                            end: { session.end() }
                        )
                        .transition(.identity)
                    }
                }
                .opacity(isLiveOpen ? 1 : 0)
                .clipped()
                .allowsHitTesting(isLiveOpen)
                .accessibilityHidden(!isLiveOpen)
            }
            if let draftEdit {
                // Quick edits are off once he writes his own change: a tap would drop his words.
                FieldBar(
                    kind: .init(draftEdit), isBusy: isDraftEditBusy, quickEdits: draftEdit.quickEdits,
                    areEditsOff: !text.isEmpty, pickQuickEdit: pickQuickEdit, cancel: cancelDraftEdit
                )
                .transition(.opacity)
            } else if let messageTarget {
                FieldBar(kind: messageTarget, cancel: cancelMessageTarget)
                    .transition(.opacity)
            }
            if let givenBack, !givenBack.wrappedValue.isEmpty {
                GivenBackRows(rows: givenBack)
                    .padding(.horizontal, Metrics.Spacing.xs)
                    .padding(.bottom, Metrics.Spacing.s)
                    .transition(Motion.settlesIn)
            }
            if !attachments.isEmpty, isAttaching {
                AttachmentTray(attachments: $attachments)
                    .transition(.opacity)
            }
            AskComposer(
                prompt: prompt, spokenPrompt: spokenPrompt,
                promptSuggestion: canOfferPromptSuggestion ? promptSuggestion : nil,
                pendant: draftEdit == nil ? pendant : nil,
                pendantNotice: pendantNotice,
                text: $text, focused: isFocused,
                keys: Composer.keys(
                    isWorking: isWorking, isEditingDraft: draftEdit != nil && !isDraftEditBusy && isSendReady,
                    text: text,
                    filesUp: attachments.map { $0.sent != nil }, takesFiles: isAttaching,
                    canSend: owner.canSend && !isDraftEditBusy && isSendReady),
                send: { words, input in
                    if draftEdit == nil, let session = liveVoiceSession, session.isOpen, attachments.isEmpty,
                        session.sendText(words)
                    {
                        text = ""
                    } else {
                        send(words, input)
                    }
                },
                onQueue: onQueue, stop: stop, plus: isAttaching ? attachMenu : nil, network: network,
                sparkle: sparkle,
                liveVoice: draftEdit == nil ? liveVoice : nil,
                liveVoiceProblem: draftEdit == nil ? liveVoiceSession?.problem : nil,
                dismissLiveVoiceProblem: { liveVoiceSession?.dismissProblem() },
                translation: translation, act: act, look: draftEdit == nil ? look : nil,
                resetKey: "\(cards.pairing):\(draftKey ?? ""):\(resetSuffix)",
                recoveryTarget: draftKey.map { "composer:draft:\($0)" } ?? owner.recoveryTargetKey,
                textFieldID: draftEdit?.ref ?? "composer",
                beganComposing: {
                    switch owner {
                    case .chat, .naming, .pluginChat: return
                    default: break
                    }
                    guard draftEdit == nil, !isWorking, life.isPaired else { return }
                    keepThreadWarmWhileComposing()
                },
                startsTalking: startsTalking,
                heldRun: dictationRun, sendStake: sendStake, onDictating: onDictating,
                hasAttachments: !attachments.isEmpty && isAttaching,
                isUnderBar: draftEdit != nil || messageTarget != nil
            )
            .identified(
                draftEdit.map { edit in !edit.isByHand ? AID.askChange(edit.ref) : AID.askHandEdit(edit.ref) }
            )
            .composerGlassRow(hasLeadingKey: isAttaching)
        }
        .motion(Motion.keyboardRoom, value: chromeMotionState)
        .onAppear { bindLiveVoiceRestore() }
        .onChange(of: liveVoiceSession?.isOpen) { _, _ in bindLiveVoiceRestore() }
        .onChange(of: liveVoiceSnapshot) { _, next in
            if let next { frozenLiveBar = next }
        }
        .task(id: liveVoiceSession?.isOpen) { await dropClosedLiveBar() }
        .task(id: isTakingShares) { await takeShares() }
        .onChange(of: draftKey) { _, key in focusDraftEdit(key) }
        .onKeyPress(.escape, phases: .down) { _ in
            guard draftEdit != nil else { return .ignored }
            cancelDraftEdit()
            return .handled
        }
    }

    /// Keeps the bar while it closes, then takes it away.
    private func dropClosedLiveBar() async {
        if liveVoiceSession?.isOpen == true {
            isLiveBarClosing = true
        } else if isLiveBarClosing {
            do { try await Task.sleep(for: .seconds(0.6)) } catch { return }
            isLiveBarClosing = false
        }
    }

    private struct FrozenLiveBar: Equatable {
        var speaker: LiveVoiceSession.Speaker = .idle
        var words: String = ""
        var restingWords: String = ""
        var isMuted: Bool = false
    }

    private var liveVoiceSnapshot: FrozenLiveBar? {
        guard let session = liveVoiceSession, session.isOpen else { return nil }
        return FrozenLiveBar(
            speaker: session.speaker, words: session.shownWords, restingWords: session.restingWords,
            isMuted: session.isMuted
        )
    }

    private func bindLiveVoiceRestore() {
        liveVoiceSession?.onRestoreUnsentTexts = { unsent in
            let joined = unsent.joined(separator: "\n")
            guard !joined.isEmpty else { return }
            text = text.isEmpty ? joined : "\(joined)\n\(text)"
        }
    }

    private func keepThreadWarmWhileComposing() {
        Task { await thread.keepWarm() }
    }

    /// A draft edit gives the words a field of their own (`textFieldID`): the focus asked with the edit went to the one
    /// it replaced, so the new one takes it once drawn (on the page he sees).
    private func focusDraftEdit(_ ref: String?) {
        guard ref != nil, isTopLayer else { return }
        Task { @MainActor in isFocused.wrappedValue = true }
    }

    /// The plus before the words: a standalone UIKit `UIButton` menu anchor over the Liquid Glass `+` disc so iOS 26
    /// presents the contextual menu from the `+` button alone instead of morphing the entire enclosing `ComposerGlass`
    /// pill into the popup menu.
    private var attachMenu: some View {
        let (startPairing, startOwner, target) = (cards.pairing, owner, life.pairedLife)
        return Glyph(.plus, size: 20).foregroundStyle(Palette.fg)
            .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
            .glassEffect(Glass.bar.interactive(), in: .circle)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            .overlay {
                AttachMenuButton(
                    hasCurrentScreen: canCaptureScreen && settings.value?.isComposerScreenCaptureOn == true,
                    onCamera: {
                        door.open(
                            .mediaPicker(
                                .camera { image in
                                    Task {
                                        do {
                                            add(
                                                [try await AskAttachment.photo(image)], pairing: startPairing,
                                                owner: startOwner, target: target)
                                        } catch {
                                            say(error.isOutOfSpace ? PhoneCopy.phoneIsFull : "Couldn’t add that photo")
                                        }
                                    }
                                }), zoom: .system)
                    },
                    onCurrentScreen: {
                        // The menu closes first, so the picture is the screen he was on, not the menu.
                        Task {
                            do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
                            add(
                                [await AskAttachment.currentScreen()].compactMap(\.self), pairing: startPairing,
                                owner: startOwner, target: target)
                        }
                    },
                    onPhotos: {
                        door.open(
                            .mediaPicker(
                                .photos { photos in
                                    add(photos, pairing: startPairing, owner: startOwner, target: target)
                                }), zoom: .system)
                    },
                    onFiles: {
                        door.open(
                            .mediaPicker(
                                .files(types: [.item]) { result in
                                    Task {
                                        let urls: [URL]
                                        do { urls = try result.get() } catch {
                                            if error.isOutOfSpace { say(PhoneCopy.phoneIsFull) }
                                            return
                                        }
                                        let read = await AskAttachment.files(at: urls)
                                        add(read.attachments, pairing: startPairing, owner: startOwner, target: target)
                                        say(read, of: urls.count, orElse: "Couldn’t read all of those files")
                                    }
                                }), zoom: .system)
                    }
                )
            }
            .contentShape(.rect)
    }

    /// Takes what he picked and starts each upload at once — dropping completions whose
    /// captured pairing or live composer owner has already expired so an earlier pairing's or dismissed/loading card's
    /// photo never lands in the main chat tray or uploads to a new Mac. A chat's owner never changes: what he picked
    /// there lands in that chat's slot, even once he left its page.
    /// False when it took nothing: that pairing or composer is gone.
    @discardableResult
    private func add(
        _ picked: [AskAttachment], pairing: Int, owner startOwner: ComposerOwner, target: PairedLife?
    ) -> Bool {
        let currentOwner: ComposerOwner =
            switch startOwner {
            case .chat, .pluginChat: startOwner
            default: ComposerOwner.current(door: door, cards: cards, matters: matters, people: people)
            }
        guard pairing == cards.pairing, startOwner == currentOwner || startOwner.resolvedInto(currentOwner) else {
            return false
        }
        if uploadsAttachments {
            let isChat = if case .chat = startOwner { true } else { false }
            picked.forEach { life.upload($0, for: target, isChat: isChat, chat: chat) }
        } else {
            picked.forEach { $0.markReadyLocal() }
        }
        attachments.append(contentsOf: picked)
        return true
    }

    private var isTakingShares: Bool {
        canTakeShares && scenePhase == .active && owner == .thread && draftEdit == nil && life.isPaired
    }

    /// Takes the waiting shares, oldest first, each whole: it is deleted only once its files are in the tray and its
    /// words after his.
    private func takeShares() async {
        guard isTakingShares else { return }
        let inbox = SharedInbox(folder: AppGroup.shares)
        inbox.removeAbandoned(now: .now)
        for share in inbox.waiting() {
            let (pairing, target) = (cards.pairing, life.pairedLife)
            let read = await AskAttachment.shared(at: share.files)
            guard !Task.isCancelled, add(read.attachments, pairing: pairing, owner: .thread, target: target) else {
                return
            }
            if let words = share.words { text = text.isEmpty ? words : "\(text)\n\(words)" }
            inbox.remove(share)
            say(read, of: share.files.count, orElse: "Couldn’t read all of what you shared")
        }
    }

    /// Says why when some of the `count` items were left out.
    private func say(_ read: AskAttachment.Batch, of count: Int, orElse title: String) {
        guard read.attachments.count < count else { return }
        say(read.isPhoneFull ? PhoneCopy.phoneIsFull : title)
    }

    private func say(_ title: String) {
        toasts.post(Toast(mark: .clip, title: title), about: .notice("share"), stay: .seconds(5))
    }
}

/// Reveals or collapses `LiveVoiceBar` by height and opacity (matching CSS `grid-template-rows: 0fr -> 1fr`)
/// while keeping the bar's internal layout (words above, controls below) at full natural size from frame 0.
private struct LiveVoiceBarReveal: Layout, Animatable {
    var progress: CGFloat

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        // Always the field's width, so the bar opens upward alone and its sides are never cut.
        let width = proposal.width ?? 320
        let t = min(max(progress, 0), 1)
        guard t > 0, let child = subviews.first else { return CGSize(width: width, height: 0) }
        let full = child.sizeThatFits(.init(width: width, height: nil))
        return CGSize(width: width, height: full.height * t)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let child = subviews.first else { return }
        let unconstrained = ProposedViewSize(width: bounds.width, height: nil)
        let full = child.sizeThatFits(unconstrained)
        child.place(
            at: CGPoint(x: bounds.minX, y: bounds.maxY - full.height),
            anchor: .topLeading,
            proposal: unconstrained
        )
    }
}

private struct AttachMenuButton: UIViewRepresentable {
    let hasCurrentScreen: Bool
    let onCamera: () -> Void
    let onCurrentScreen: () -> Void
    let onPhotos: () -> Void
    let onFiles: () -> Void

    final class Coordinator {
        var hasCurrentScreen = false
        var onCamera: () -> Void = {}
        var onCurrentScreen: () -> Void = {}
        var onPhotos: () -> Void = {}
        var onFiles: () -> Void = {}
        var didBuildMenu = false
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .attachmentMenu)
        button.showsMenuAsPrimaryAction = true
        button.backgroundColor = .clear
        button.accessibilityLabel = "Add photos or files"
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        let coordinator = context.coordinator
        coordinator.onCamera = onCamera
        coordinator.onCurrentScreen = onCurrentScreen
        coordinator.onPhotos = onPhotos
        coordinator.onFiles = onFiles
        guard
            !coordinator.didBuildMenu
                || coordinator.hasCurrentScreen != hasCurrentScreen
        else { return }
        coordinator.didBuildMenu = true
        coordinator.hasCurrentScreen = hasCurrentScreen
        // Asked as the menu opens, never on a redraw: iOS takes over 10 ms to answer, and a busy camera changes it.
        var actions: [UIMenuElement] = [
            UIDeferredMenuElement.uncached { show in
                show(
                    PhoneServices.permissions.contains(.camera)
                        && UIImagePickerController.isSourceTypeAvailable(.camera)
                        ? [UIAction(title: "Camera", image: Glyph.uiImage(.camera)) { _ in coordinator.onCamera() }]
                        : [])
            }
        ]
        if hasCurrentScreen {
            actions.append(
                UIAction(title: "Current screen", image: Glyph.uiImage(.full)) { _ in coordinator.onCurrentScreen() }
            )
        }
        actions.append(UIAction(title: PhoneCopy.photos, image: Glyph.uiImage(.photo)) { _ in coordinator.onPhotos() })
        actions.append(UIAction(title: "Files", image: Glyph.uiImage(.clip)) { _ in coordinator.onFiles() })
        button.menu = UIMenu(children: actions)
    }
}
