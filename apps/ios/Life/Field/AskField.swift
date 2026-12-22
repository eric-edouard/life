import LifeThreadState
import LifeWire
import LifeUI
import Sharing
import SwiftUI

extension EnvironmentValues {
    /// Puts words in the persistent `AskField` and focuses it: his question to edit and send again, or the words he
    /// selected to ask about; or opens the field's reply bar on an answer (set by `RootView`).
    @Entry var fillAsk: FillAsk?
}

struct FillAsk {
    let fill: @MainActor (String) -> Void
    /// His next words reply to this answer; the words already in the field stay.
    let reply: @MainActor (ThreadEntry) -> Void
    @MainActor func callAsFunction(_ words: String) { fill(words) }
}

extension ComposerOwner {
    /// Life's field's owner, from the active Life or Inbox tab's pages only (never Messaging's).
    @MainActor static func current(door: OutsideThreadDoor, life: LifeStore) -> Self {
        guard let top = door.topField else { return .thread }
        switch top {
        case .ask(let presentation):
            let resolvedRef: String? =
                switch presentation.kind {
                case .ref(let id, _, _), .evidence(let id, _, _): id
                default: life.cards.openedAsk(for: presentation.id)
                }
            if let naming = life.cards.naming, resolvedRef == naming { return .naming(naming) }
            if case .voices = presentation.kind, life.cards.openedAsk(for: presentation.id) == nil {
                return .voices(presentation.id)
            }
            if life.cards.isOpenedAskSettled(id: presentation.id) { return .settled(presentation.id) }
            return .ask(presentation.id, ref: life.cards.openedAsk(for: presentation.id))
        case .matter(let presentation):
            return .matter(presentation.id, resolved: life.matters[presentation.matterId]?.value != nil)
        case .profile(let presentation):
            return .profile(presentation.id, resolved: life.person[presentation.ref]?.value != nil)
        default: return .thread
        }
    }

    /// Stable destination identifier for crash-safe dictation recovery, isolating Ask Life, overlays, and each chat.
    var recoveryTargetKey: String {
        switch self {
        case .thread: "composer:thread"
        case .ask(let id, ref: let ref): "composer:ask:\(ref ?? id.uuidString)"
        case .voices(let id): "composer:voices:\(id.uuidString)"
        case .settled(let id): "composer:settled:\(id.uuidString)"
        case .matter(let id, _): "composer:matter:\(id.uuidString)"
        case .profile(let id, _): "composer:profile:\(id.uuidString)"
        case .naming(let id): "composer:naming:\(id)"
        case .chat(let target):
            switch target {
            case .chat(let chat): "composer:chat:\(chat.description)"
            case .person(let person): "composer:person:\(person)"
            }
        }
    }
}

/// The one persistent field at the bottom of the app (chat, Ask, Matter, Profile): type, or hold the microphone to
/// talk, then send. Adapts its placeholder to the open overlay, or joins a bar above the field when hand-editing a
/// draft. While Life answers it stays open: empty, it keeps the microphone beside Stop; with words, Send, which
/// steers the answer under way (Life takes words sent mid-answer into that turn; the phone never holds them back).
struct AskField: View {
    /// What this field speaks to, from its placement: Life's field passes `ComposerOwner.current(door:life:)`, a chat
    /// page's field its fixed `.chat`, so no owner is computed across tabs.
    let owner: ComposerOwner
    @Binding var text: String
    /// Photos and files going with his next ask, shown in the tray over the words; a chat page's field binds its
    /// `ComposerStore` slot, so an upload ending after he left the page still lands there.
    @Binding var attachments: [AskAttachment]
    /// Whether this send takes files: not his words into a matter's conversation, which takes words only.
    var canAttach = true
    /// The main chat's field, in front of everything: it takes what he shared from another app.
    var canTakeShares = false
    let isWorking: Bool
    var isFocused: FocusState<Bool>.Binding
    /// Context-aware placeholder when an Ask, Matter, or Profile overlay is open.
    var contextPrompt: String?
    /// Predicted follow-up prompt offered when the main Life thread composer is empty and idle.
    var promptSuggestion: String?
    /// Active pendant wake-word request shown inside the composer pill while listening or confirming.
    var pendant: PendantComposer? = nil
    /// Dismissible pendant/wake notice shown inside `ComposerErrorCard`.
    var pendantNotice: PendantNotice? = nil
    /// Active hand-edit of a draft in the same persistent field.
    var draftEdit: DraftEdit?
    /// A hand edit's bubbles before the field's own text (`ThreadRequests.draftEditRows`), one row each above it.
    var draftRows: Binding<[String]> = .constant([])
    let send: (String) -> Void
    let stop: () -> Void
    var cancelDraftEdit: () -> Void = {}
    /// The message or answer his Send replies to or edits (a draft edit takes the bar first).
    var messageTarget: FieldBar.Kind?
    var cancelMessageTarget: () -> Void = {}
    /// False while what Send would send may not go yet (a chat's bubble still translating, too many bubbles): muted.
    var isSendReady = true

    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var dictationResetToken = 0
    private var isAttaching: Bool { canAttach && draftEdit == nil }

    private var hasBar: Bool { draftEdit != nil || messageTarget != nil }

    private var prompt: String {
        switch draftEdit?.kind {
        case .byHand: return "Your message"
        case .byWords: return "What do you want to change?"
        case nil: break
        }
        return contextPrompt
            ?? (dynamicTypeSize.isAccessibilitySize ? PhoneCopy.askLifeShort : "Ask Life or hold to talk")
    }

    private var canOfferPromptSuggestion: Bool {
        owner == .thread && draftEdit == nil && messageTarget == nil && contextPrompt == nil && !isWorking
    }

    private var isDraftEditBusy: Bool {
        guard let ref = draftEdit?.ref else { return false }
        return life.state(of: .answer(ref: ref)).isRunning
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            if let draftEdit {
                FieldBar(kind: .init(draftEdit), isBusy: isDraftEditBusy, cancel: cancelDraftEdit)
                    .transition(.identity)
            } else if let messageTarget {
                FieldBar(kind: messageTarget, cancel: cancelMessageTarget)
                    .transition(.identity)
            }
            if !draftRows.wrappedValue.isEmpty {
                DraftBubbleRows(rows: draftRows, isBusy: isDraftEditBusy)
                    .padding(.horizontal, Metrics.Spacing.xs)
                    .padding(.bottom, Metrics.Spacing.s)
                    .transition(.identity)
            }
            if !attachments.isEmpty, isAttaching {
                AttachmentTray(attachments: $attachments, retry: upload)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            AskComposer(
                prompt: prompt, promptSuggestion: canOfferPromptSuggestion ? promptSuggestion : nil,
                pendant: draftEdit == nil ? pendant : nil,
                pendantNotice: pendantNotice,
                text: $text, focused: isFocused,
                keys: Composer.keys(
                    isWorking: isWorking, isEditingDraft: draftEdit != nil && !isDraftEditBusy, text: text,
                    filesUp: attachments.map { $0.sent != nil }, takesFiles: isAttaching,
                    canSend: owner.canSend && !isDraftEditBusy && isSendReady),
                send: send, stop: stop, plus: isAttaching ? attachMenu : nil,
                resetKey: "\(life.cards.pairing):\(draftEdit?.ref ?? ""):\(dictationResetToken)",
                recoveryTarget: draftEdit.map { "composer:draft:\($0.ref)" } ?? owner.recoveryTargetKey,
                textFieldID: draftEdit?.ref ?? "composer",
                beganComposing: {
                    switch owner {
                    case .chat, .naming: return
                    default: break
                    }
                    guard draftEdit == nil, !isWorking, life.isPaired else { return }
                    keepThreadWarmWhileComposing()
                }
            )
            .identified(
                draftEdit.map { edit in edit.kind == .byWords ? AID.askChange(edit.ref) : AID.askHandEdit(edit.ref) }
            )
            .font(.ownerMessage).foregroundStyle(Palette.fg)
            .padding(.leading, isAttaching ? Metrics.Spacing.s : Metrics.Spacing.l)
            .padding(.trailing, Metrics.Spacing.s)
            .background(hasBar ? Palette.tint : .clear, in: .rect(cornerRadius: Metrics.Radius.sheet))
            .padding(.horizontal, hasBar ? Metrics.Spacing.xs : Metrics.Spacing.zero)
            .padding(.bottom, hasBar ? Metrics.Spacing.xs : Metrics.Spacing.zero)
        }
        // Not `.interactive()`: it takes the taps meant for the +'s menu once the field grows.
        .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
        .motion(Motion.standard, value: attachments)
        .motion(Motion.standard, value: pendantNotice?.id)
        // Anew when the tray changes: a share that had no room comes in once it has.
        .task(id: isTakingShares ? attachments.count : nil) { await takeShares() }
        .onChange(of: draftEdit?.ref) { _, ref in focusDraftEdit(ref) }
        .onChange(of: owner) { old, new in
            if old != new, !old.resolvedInto(new) {
                dictationResetToken += 1
                if draftEdit == nil { text = "" }
                attachments = []
            }
        }
    }

    private func keepThreadWarmWhileComposing() {
        Task { await life.thread.keepWarm() }
    }

    /// A draft edit gives the words a field of their own (`textFieldID`): the focus asked with the edit went to the one
    /// it replaced, so the new one takes it once drawn (on the page he sees).
    private func focusDraftEdit(_ ref: String?) {
        guard ref != nil, isTopLayer else { return }
        Task { @MainActor in isFocused.wrappedValue = true }
    }

    /// The plus before the words: the system's menu of where a photo or file comes from (the camera, the screen he is on
    /// while Developer tools' Screen capture in composer is on, his photos, his files), each with its mark.
    private var attachMenu: some View {
        Menu {
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button {
                    let (startPairing, startOwner, target) = (
                        life.cards.pairing, owner, life.pairedLife
                    )
                    door.open(
                        .camera { image in
                            Task {
                                add(
                                    [await AskAttachment.photo(image)].compactMap(\.self), pairing: startPairing,
                                    owner: startOwner, target: target)
                            }
                        })
                } label: {
                    Label {
                        Text("Camera")
                    } icon: {
                        Glyph.image(.camera)
                    }
                }
            }
            if life.settings.value?.isComposerScreenCaptureOn == true {
                currentScreenButton
            }
            Button {
                let (startPairing, startOwner, target) = (
                    life.cards.pairing, owner, life.pairedLife
                )
                door.open(
                    .photos(limit: AskAttachment.most - attachments.count) { photos in
                        add(photos, pairing: startPairing, owner: startOwner, target: target)
                    })
            } label: {
                Label {
                    Text(PhoneCopy.photos)
                } icon: {
                    Glyph.image(.photo)
                }
            }
            Button {
                let (startPairing, startOwner, target) = (
                    life.cards.pairing, owner, life.pairedLife
                )
                door.open(
                    .filesPicker(types: [.item]) { result in
                        Task {
                            let urls: [URL]
                            do { urls = try result.get() } catch { urls = [] }
                            add(
                                await AskAttachment.files(at: urls), pairing: startPairing,
                                owner: startOwner, target: target)
                        }
                    })
            } label: {
                Label {
                    Text("Files")
                } icon: {
                    Glyph.image(.clip)
                }
            }
        } label: {
            Glyph(.plus, size: 20).foregroundStyle(Palette.fg)
                .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                .background(Palette.fg.opacity(Metrics.Opacity.well), in: .circle)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .menuOrder(.fixed)
        .disabled(attachments.count >= AskAttachment.most)
        .accessibilityLabel("Add photos or files")
    }

    /// Current screen: a picture of the screen he is on.
    private var currentScreenButton: some View {
        Button {
            let (startPairing, startOwner, target) = (
                life.cards.pairing, owner, life.pairedLife
            )
            // The menu closes first, so the picture is the screen he was on, not the menu.
            Task {
                do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
                add(
                    [await AskAttachment.currentScreen()].compactMap(\.self), pairing: startPairing,
                    owner: startOwner, target: target)
            }
        } label: {
            Label {
                Text("Current screen")
            } icon: {
                Glyph.image(.full)
            }
        }
    }

    /// Takes what he picked, up to the most an ask carries, and starts each upload at once — dropping completions whose
    /// captured pairing or live composer owner has already expired so an earlier pairing's or dismissed/loading card's
    /// photo never lands in the main chat tray or uploads to a new Mac. A chat's owner never changes: what he picked
    /// there lands in that chat's slot, even once he left its page.
    /// False when it took nothing: that pairing or composer is gone.
    @discardableResult
    private func add(
        _ picked: [AskAttachment], pairing: Int, owner startOwner: ComposerOwner, target: PairedLife?
    ) -> Bool {
        let currentOwner: ComposerOwner =
            if case .chat = startOwner { startOwner } else { ComposerOwner.current(door: door, life: life) }
        guard pairing == life.cards.pairing, startOwner == currentOwner || startOwner.resolvedInto(currentOwner) else {
            return false
        }
        let taken = picked.prefix(AskAttachment.most - attachments.count)
        attachments.append(contentsOf: taken)
        taken.forEach { upload($0.id, target: target) }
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
            guard attachments.count + share.files.count <= AskAttachment.most else {
                sayOfShare("What you shared waits until these are sent")
                return
            }
            let (pairing, target) = (life.cards.pairing, life.pairedLife)
            let files = await AskAttachment.shared(at: share.files)
            guard !Task.isCancelled, add(files, pairing: pairing, owner: .thread, target: target) else { return }
            if let words = share.words { text = text.isEmpty ? words : "\(text)\n\(words)" }
            inbox.remove(share)
            if files.count < share.files.count { sayOfShare("Couldn’t read all of what you shared") }
        }
    }

    private func sayOfShare(_ title: String) {
        life.toasts.post(Toast(mark: .clip, title: title), about: .notice("share"), stay: .seconds(5))
    }

    /// Sends one to Life's Mac; its tile shows how that went.
    private func upload(_ id: AskAttachment.ID) { upload(id, target: life.pairedLife) }

    private func upload(_ id: AskAttachment.ID, target: PairedLife?) {
        guard let at = attachments.firstIndex(where: { $0.id == id }) else { return }
        let startPairing = life.cards.pairing
        let attachment = attachments[at]
        guard let data = attachment.data else { return }
        guard data.count <= AskAttachment.largest else {
            attachments[at].failure = PhoneCopy.fileTooLarge
            return
        }
        attachments[at].failure = nil
        Task {
            let outcome: Result<ThreadFile, MCPError>
            do {
                outcome = .success(
                    try await life.upload(
                        data, name: attachment.name, type: attachment.mime, for: target, keepLocal: false))
            } catch {
                outcome = .failure(MCPError.of(error))
            }
            guard startPairing == life.cards.pairing, let at = attachments.firstIndex(where: { $0.id == id }) else {
                return
            }
            switch outcome {
            case .success(let file):
                // A chat's file stays only on Life's Mac (SECURITY S1); his asks' files keep a copy for the thread.
                if case .chat = owner {} else { life.keepLocalCopy(data, as: file) }
                attachments[at].sent = file
                attachments[at].data = nil
            case .failure(let failure): attachments[at].failure = failure.reason
            }
        }
    }
}
