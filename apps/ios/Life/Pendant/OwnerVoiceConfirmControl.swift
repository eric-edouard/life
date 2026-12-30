import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// Inline owner-voice confirmation control shared by voice-refused thread entries and Pendant "Maybe you" rows.
///
/// Receives an already-validated `OwnerVoiceCandidate` from the parent screen's single batched
/// `OwnerVoiceCandidateBatcher` (makes no candidate requests of its own). Tapping plays `#4350`'s shared
/// `ReadAlong` voice clip (19 pt timed-highlighting words, no speed row), prompts
/// "Is this your voice? This helps Life recognize you next time.", and confirms `{ jobId, turnIndex, start, end }`
/// with one automatic retry on failure, then its pill again; a rare refusal hides quietly (zero error states).
/// By itself it only teaches the voice (`ServerClient.confirmOwnerVoice`); a refused wake in the thread gives its own
/// `confirmAction`, which also runs the request.
struct OwnerVoiceConfirmControl: View {
    let candidate: OwnerVoiceCandidate
    var actionLabel: String = OwnerVoiceRecovery.actionLabel
    var autoplays = true
    var topPadding: CGFloat = Metrics.Spacing.zero
    var accessibilityPrefix: String
    var confirmAction: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)?
    var onConfirmFinished: ((OwnerVoiceRecovery.ConfirmState) -> Void)?

    @Environment(SyncStore.self) private var sync
    @Environment(PlaybackStore.self) private var playback
    @Environment(\.colorScheme) private var colorScheme
    @State private var state: OwnerVoiceRecovery.ConfirmState
    @State private var confirmTask: Task<Void, Never>?

    init(
        candidate: OwnerVoiceCandidate,
        actionLabel: String = OwnerVoiceRecovery.actionLabel,
        autoplays: Bool = true,
        topPadding: CGFloat = Metrics.Spacing.zero,
        accessibilityPrefix: String,
        initialState: OwnerVoiceRecovery.ConfirmState = .ready,
        confirmAction: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)? = nil,
        onConfirmFinished: ((OwnerVoiceRecovery.ConfirmState) -> Void)? = nil
    ) {
        self.candidate = candidate
        self.actionLabel = actionLabel
        self.autoplays = autoplays
        self.topPadding = topPadding
        self.accessibilityPrefix = accessibilityPrefix
        self.confirmAction = confirmAction
        self.onConfirmFinished = onConfirmFinished
        _state = State(initialValue: initialState)
    }

    var body: some View {
        Group {
            switch state {
            case .hidden:
                EmptyView()
            case .ready:
                Button(actionLabel) {
                    Motion.animate(Motion.standard) { state = .listening }
                }
                .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                .padding(.top, topPadding)
                .accessibilityIdentifier("\(accessibilityPrefix).action")
                .appears(Motion.fade)
            case .listening:
                playerCard(isConfirming: false)
                    .padding(.top, topPadding)
                    .appears(Motion.fade)
            case .confirming:
                playerCard(isConfirming: true)
                    .padding(.top, topPadding)
            case .added:
                OwnerVoiceAddedLine(topPadding: topPadding, accessibilityPrefix: accessibilityPrefix)
            }
        }
        .motion(Motion.standard, value: state)
        .onDisappear {
            confirmTask?.cancel()
            confirmTask = nil
            if state == .listening { playback.stop() }
        }
    }

    private func playerCard(isConfirming: Bool) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(OwnerVoiceRecovery.confirmPrompt)
                .font(.line)
                .foregroundStyle(colorScheme == .dark ? Palette.fg.opacity(0.76) : Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("\(accessibilityPrefix).prompt")

            if let source = readAlongSource {
                ReadAlong(
                    source: source,
                    isDimmedBeforePlay: false,
                    isVoiceCard: true,
                    transcriptFont: .clipTranscript,
                    wordRowSpacing: 6,
                    unlitStyle: colorScheme == .dark ? Palette.fg.opacity(0.66) : Palette.muted
                )
                .id(candidate.id)
                .task(id: candidate.id) {
                    guard autoplays, !isConfirming, source.audio != nil, playback.playingID != source.playbackID
                    else { return }
                    let played = await playback.play(source, at: 0, id: source.playbackID)
                    if played, Task.isCancelled, playback.playingID == source.playbackID { playback.stop() }
                }
                .accessibilityIdentifier("\(accessibilityPrefix).player")
            }

            HStack(spacing: Metrics.Spacing.s) {
                Button(OwnerVoiceRecovery.confirmButtonLabel) { confirm() }
                    .buttonStyle(.pill(.filled, size: .compact, isBusy: isConfirming, isCompactWidth: true))
                    .accessibilityIdentifier("\(accessibilityPrefix).confirm")
                Button(PhoneCopy.cancel) { cancel() }
                    .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                    .disabled(isConfirming)
                    .accessibilityIdentifier("\(accessibilityPrefix).cancel")
            }
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tint)
    }

    private var readAlongSource: ReadAlongSource? {
        guard let uuid = candidate.jobUUID, let clip = candidate.readAlong else { return nil }
        return ReadAlongSource(
            audio: .clip(uuid, from: candidate.start, to: candidate.end),
            text: clip.text,
            words: clip.timedWords
        )
    }

    private func confirm() {
        guard state == .listening else { return }
        playback.stop()
        state = .confirming
        let clip = candidate
        let runConfirm: (@Sendable () async throws -> OwnerVoiceConfirmation)?
        if let confirmAction {
            runConfirm = { try await confirmAction(clip) }
        } else if let client = sync.client {
            runConfirm = {
                try await client.confirmOwnerVoice(
                    jobId: clip.jobId, turnIndex: clip.turnIndex, start: clip.start, end: clip.end)
            }
        } else {
            runConfirm = nil
        }
        guard let runConfirm else {
            Motion.animate(Motion.standard) {
                state = .hidden
                onConfirmFinished?(.hidden)
            }
            return
        }
        confirmTask?.cancel()
        confirmTask = Task {
            let outcome = await OwnerVoiceRecovery.confirmWithSingleRetry(runConfirm)
            guard !Task.isCancelled else { return }
            Motion.animate(Motion.standard) {
                state = outcome
                // The pill again: nothing finished, and its clip is still needed.
                if outcome != .ready { onConfirmFinished?(outcome) }
            }
        }
    }

    private func cancel() {
        confirmTask?.cancel()
        confirmTask = nil
        playback.stop()
        Motion.animate(Motion.standard) {
            state = .ready
        }
    }
}

/// Shared inline success row shown after a clip is confirmed as the owner's voice, keeping feedback visible even
/// after the parent invalidates the turn's candidate cache entry.
struct OwnerVoiceAddedLine: View {
    var topPadding: CGFloat = Metrics.Spacing.zero
    var accessibilityPrefix: String

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.s) {
            Glyph(.tick, size: Metrics.Spacing.l)
                .foregroundStyle(Palette.ok)
                .accessibilityHidden(true)
            Text(OwnerVoiceRecovery.addedMessage)
                .font(.line)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, topPadding)
        .accessibilityIdentifier("\(accessibilityPrefix).added")
        .appears(Motion.fade)
    }
}
