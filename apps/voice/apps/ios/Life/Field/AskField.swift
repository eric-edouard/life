import LifeConnector
import LifeUI
import SwiftUI

extension EnvironmentValues {
    /// Puts words in the persistent `AskField` and focuses it: his question to edit and send again, or the words he
    /// selected to ask about (set by `RootView`).
    @Entry var fillAsk: FillAsk?
}

struct FillAsk {
    let fill: @MainActor (String) -> Void
    @MainActor func callAsFunction(_ words: String) { fill(words) }
}

/// Live identity of the surface currently owning the persistent composer (`AskField`): one source of truth for
/// text/attachment cleanup, dictation reset, and attachment picker guards, distinguishing a loading Ask overlay from
/// the main thread while preserving input across a loading-to-resolved transition on the same presentation.
enum ComposerOwner: Equatable {
    case thread
    case ask(UUID, ref: String?)
    case settled(UUID)
    case matter(UUID, resolved: Bool)
    case profile(UUID, resolved: Bool)
    case naming(String)

    @MainActor static func current(door: OutsideThreadDoor, life: LifeStore) -> Self {
        if let naming = life.asks.naming { return .naming(naming) }
        guard let top = door.topOverlay else { return .thread }
        switch top {
        case .ask(let presentation):
            if life.asks.isOpenedAskSettled(id: presentation.id) { return .settled(presentation.id) }
            return .ask(presentation.id, ref: life.asks.openedAsk(for: presentation.id))
        case .matter(let presentation):
            return .matter(presentation.id, resolved: life.matters[presentation.matterId]?.value != nil)
        case .profile(let presentation):
            return .profile(presentation.id, resolved: life.person[presentation.ref]?.value != nil)
        default: return .thread
        }
    }

    /// False while an Ask, Matter, or Profile overlay is still loading or failed to resolve, so Send stays unlit and
    /// blocked until the presentation can receive a follow-up.
    var canSend: Bool {
        switch self {
        case .ask(_, ref: nil), .matter(_, resolved: false), .profile(_, resolved: false): false
        default: true
        }
    }

    /// True when `self` was a loading overlay that just resolved on the same presentation.
    func resolvedInto(_ next: Self) -> Bool {
        switch (self, next) {
        case (.ask(let a, ref: nil), .ask(let b, ref: .some)): a == b
        case (.matter(let a, resolved: false), .matter(let b, resolved: true)): a == b
        case (.profile(let a, resolved: false), .profile(let b, resolved: true)): a == b
        default: false
        }
    }
}

/// The one persistent field at the bottom of the app (chat, Ask, Matter, Profile): type, or hold the microphone to
/// talk, then send. Adapts its placeholder to the open overlay, or joins a bar above the field when hand-editing a
/// draft. While Life answers it stays open: empty, its keys are one Stop; with words, Send, which
/// steers the answer under way (Life takes words sent mid-answer into that turn; the phone never holds them back).
struct AskField: View {
    @Binding var text: String
    /// Photos and files going with his next ask, shown in the tray over the words.
    @Binding var attachments: [AskAttachment]
    /// Whether this send takes files: not his words into a matter's conversation, which takes words only.
    var canAttach = true
    let isWorking: Bool
    /// Whether a dictation run is under way: the glass moves with it.
    @State private var isSpeaking = false
    var isFocused: FocusState<Bool>.Binding
    /// Context-aware placeholder when an Ask, Matter, or Profile overlay is open.
    var contextPrompt: String?
    /// Active hand-edit of a draft in the same persistent field.
    var draftEdit: ThreadAsks.DraftEdit?
    let send: () -> Void
    let stop: () -> Void
    var cancelDraftEdit: () -> Void = {}

    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @State private var dictationResetToken = 0
    private var isAttaching: Bool { canAttach && draftEdit == nil }

    private var hasBar: Bool { draftEdit != nil }

    private var prompt: String {
        switch draftEdit?.kind {
        case .byHand: return "Your message"
        case .byWords: return "What do you want to change?"
        case nil: break
        }
        return contextPrompt ?? "Ask Life or hold to talk"
    }

    private var owner: ComposerOwner { ComposerOwner.current(door: door, life: life) }

    private var isDraftEditBusy: Bool {
        guard let ref = draftEdit?.ref else { return false }
        return life.state(of: .answer(ref: ref)).isRunning
    }

    var body: some View {
        VStack(spacing: 0) {
            if let draftEdit { editBar(draftEdit) }
            if !attachments.isEmpty, isAttaching {
                AttachmentTray(attachments: $attachments, retry: upload)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            AskComposer(
                prompt: prompt, text: $text, focused: isFocused,
                keys: Composer.keys(
                    isWorking: isWorking, isEditingDraft: draftEdit != nil && !isDraftEditBusy, text: text,
                    filesUp: attachments.map { $0.sent != nil }, takesFiles: isAttaching,
                    canSend: owner.canSend && !isDraftEditBusy),
                send: send, stop: stop, listening: $isSpeaking, plus: isAttaching ? attachMenu : nil,
                resetKey: "\(life.asks.pairing):\(draftEdit?.ref ?? ""):\(dictationResetToken)"
            )
            .identified(
                draftEdit.map { edit in edit.kind == .byWords ? AID.askChange(edit.ref) : AID.askHandEdit(edit.ref) }
            )
            .font(.ownerMessage).foregroundStyle(Palette.fg)
            .padding(.leading, isAttaching ? Metrics.Spacing.xs : Metrics.Spacing.l)
            .padding(.trailing, Metrics.Spacing.xs)
            .background(hasBar ? Palette.tint : .clear, in: .rect(cornerRadius: Metrics.Radius.sheet))
            .padding(.horizontal, hasBar ? Metrics.Spacing.xs : 0)
            .padding(.bottom, hasBar ? Metrics.Spacing.xs : 0)
        }
        // Not `.interactive()`: it takes the taps meant for the +'s menu once the field grows.
        .floatingGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
        .motion(Motion.standard, value: draftEdit)
        .motion(Motion.standard, value: attachments)
        .motion(Motion.standard, value: isSpeaking)
        .onChange(of: owner) { old, new in
            if old != new, !old.resolvedInto(new) {
                dictationResetToken += 1
                if draftEdit == nil { text = "" }
                attachments = []
            }
        }
    }

    /// The plus before the words: the system's menu of where a photo or file comes from (the camera, the screen he is on,
    /// his photos, his files), each with its mark.
    private var attachMenu: some View {
        Menu {
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button {
                    let (startPairing, startOwner, target) = (
                        life.asks.pairing, ComposerOwner.current(door: door, life: life), life.pairedLife
                    )
                    door.open(
                        .camera { image in
                            Task {
                                add(
                                    [await AskAttachment.photo(image)].compactMap { $0 }, pairing: startPairing,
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
            Button {
                let (startPairing, startOwner, target) = (
                    life.asks.pairing, ComposerOwner.current(door: door, life: life), life.pairedLife
                )
                // The menu closes first, so the picture is the screen he was on, not the menu.
                Task {
                    try? await Task.sleep(for: .milliseconds(400))
                    add(
                        [await AskAttachment.currentScreen()].compactMap { $0 }, pairing: startPairing,
                        owner: startOwner, target: target)
                }
            } label: {
                Label {
                    Text("Current screen")
                } icon: {
                    Glyph.image(.full)
                }
            }
            Button {
                let (startPairing, startOwner, target) = (
                    life.asks.pairing, ComposerOwner.current(door: door, life: life), life.pairedLife
                )
                door.open(
                    .photos(limit: AskAttachment.most - attachments.count) { items in
                        Task {
                            add(
                                await AskAttachment.photos(items), pairing: startPairing, owner: startOwner,
                                target: target)
                        }
                    })
            } label: {
                Label {
                    Text("Photos")
                } icon: {
                    Glyph.image(.photo)
                }
            }
            Button {
                let (startPairing, startOwner, target) = (
                    life.asks.pairing, ComposerOwner.current(door: door, life: life), life.pairedLife
                )
                door.open(
                    .filesPicker(types: [.item]) { result in
                        Task {
                            add(
                                await AskAttachment.files(at: (try? result.get()) ?? []), pairing: startPairing,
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
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .menuOrder(.fixed)
        .disabled(attachments.count >= AskAttachment.most)
        .accessibilityLabel("Add photos or files")
    }

    /// Takes what he picked, up to the most an ask carries, and starts each upload at once — dropping completions whose
    /// captured pairing or live composer owner has already expired so an earlier pairing's or dismissed/loading card's
    /// photo never lands in the main chat tray or uploads to a new Mac.
    private func add(_ picked: [AskAttachment], pairing: Int, owner startOwner: ComposerOwner, target: PairedLife?) {
        let currentOwner = ComposerOwner.current(door: door, life: life)
        guard pairing == life.asks.pairing, startOwner == currentOwner || startOwner.resolvedInto(currentOwner) else {
            return
        }
        let taken = picked.prefix(AskAttachment.most - attachments.count)
        attachments.append(contentsOf: taken)
        taken.forEach { upload($0.id, target: target) }
    }

    /// Sends one to Life's Mac; its tile shows how that went.
    private func upload(_ id: AskAttachment.ID) { upload(id, target: life.pairedLife) }

    private func upload(_ id: AskAttachment.ID, target: PairedLife?) {
        guard let at = attachments.firstIndex(where: { $0.id == id }) else { return }
        let startPairing = life.asks.pairing
        let attachment = attachments[at]
        guard let data = attachment.data else { return }
        guard data.count <= AskAttachment.largest else {
            attachments[at].failure = "Too large: Life takes files up to 25 MB."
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
            guard startPairing == life.asks.pairing, let at = attachments.firstIndex(where: { $0.id == id }) else {
                return
            }
            switch outcome {
            case .success(let file):
                life.keepLocalCopy(data, as: file)
                attachments[at].sent = file
                attachments[at].data = nil
            case .failure(let failure): attachments[at].failure = failure.reason
            }
        }
    }

    private func editBar(_ edit: ThreadAsks.DraftEdit) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: 0) {
                Text(
                    isDraftEditBusy
                        ? "Another answer is running…"
                        : edit.kind == .byWords ? "Changing draft" : "Editing draft"
                )
                .font(.metaStrong)
                .foregroundStyle(isDraftEditBusy ? Palette.flag : Palette.muted)
                Text(edit.title).font(.bodyStrong).lineLimit(1)
            }
            Spacer(minLength: 0)
            Button(action: cancelDraftEdit) {
                Glyph(.close, size: 16).foregroundStyle(Palette.fg).frame(
                    width: Metrics.cancelDisc, height: Metrics.cancelDisc
                )
                .background(Palette.tint, in: .circle)
            }
            .buttonStyle(.plain).accessibilityLabel(edit.kind == .byWords ? "Cancel change" : "Cancel edit")
        }
        .padding(.leading, Metrics.Spacing.l).padding(.trailing, Metrics.Spacing.s).padding(
            .vertical, Metrics.Spacing.s
        )
    }
}
