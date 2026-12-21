import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// Inline owner-voice confirmation control shared by voice-refused thread entries and Pendant "Maybe you" rows.
///
/// Pre-validates the turn through `POST /owner-voice/candidates` before showing "That was me".
/// Tapping plays the `ReadAlong` voice clip (19 pt timed-highlighting words, no speed row), prompts
/// "Is this your voice? This helps Life recognize you next time.", and confirms `{ jobId, turnIndex, start, end }`
/// via `POST /owner-voice/confirm` with one automatic retry on failure. Never re-runs the request and hides quietly
/// on invalid candidates or persistent confirm failure (zero error states).
struct OwnerVoiceConfirmControl: View {
    let jobId: String
    let turnIndex: Int
    var actionLabel: String = OwnerVoiceRecovery.actionLabel
    var autoplays = true
    var topPadding: CGFloat = Metrics.Spacing.zero
    var accessibilityPrefix: String
    var loadCandidate: (@MainActor @Sendable (String, Int) async -> OwnerVoiceRecoveryClip?)?
    var confirmAction: (@MainActor @Sendable (OwnerVoiceRecoveryClip) async throws -> OwnerVoiceConfirmation)?

    @Environment(SyncStore.self) private var sync
    @Environment(PlaybackStore.self) private var playback
    @Environment(\.colorScheme) private var colorScheme
    @State private var state: OwnerVoiceRecovery.ConfirmState
    @State private var confirmTask: Task<Void, Never>?

    init(
        jobId: String,
        turnIndex: Int,
        actionLabel: String = OwnerVoiceRecovery.actionLabel,
        autoplays: Bool = true,
        topPadding: CGFloat = Metrics.Spacing.zero,
        accessibilityPrefix: String,
        initialState: OwnerVoiceRecovery.ConfirmState = .hidden,
        loadCandidate: (@MainActor @Sendable (String, Int) async -> OwnerVoiceRecoveryClip?)? = nil,
        confirmAction: (@MainActor @Sendable (OwnerVoiceRecoveryClip) async throws -> OwnerVoiceConfirmation)? = nil
    ) {
        self.jobId = jobId
        self.turnIndex = turnIndex
        self.actionLabel = actionLabel
        self.autoplays = autoplays
        self.topPadding = topPadding
        self.accessibilityPrefix = accessibilityPrefix
        self.loadCandidate = loadCandidate
        self.confirmAction = confirmAction
        _state = State(initialValue: initialState)
    }

    var body: some View {
        ZStack(alignment: .leading) {
            switch state {
            case .hidden:
                Color.clear.frame(width: 0, height: 0).accessibilityHidden(true)
            case .ready(let clip):
                Button(actionLabel) {
                    Motion.animate(Motion.standard) { state = .listening(clip) }
                }
                .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                .padding(.top, topPadding)
                .accessibilityIdentifier("\(accessibilityPrefix).action")
                .appears(Motion.fade)
            case .listening(let clip):
                playerCard(clip: clip, isConfirming: false)
                    .padding(.top, topPadding)
                    .appears(Motion.fade)
            case .confirming(let clip):
                playerCard(clip: clip, isConfirming: true)
                    .padding(.top, topPadding)
            case .added:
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
        .motion(Motion.standard, value: state)
        .task(id: "\(jobId)#\(turnIndex)") {
            guard case .hidden = state else { return }
            let clip: OwnerVoiceRecoveryClip?
            if let loadCandidate {
                clip = await loadCandidate(jobId, turnIndex)
            } else if let client = sync.client {
                clip = await client.ownerVoiceRecoveryCandidate(jobId: jobId, turnIndex: turnIndex)
            } else {
                clip = nil
            }
            guard !Task.isCancelled, let clip, clip.isPlayable else { return }
            Motion.animate(Motion.standard) { state = .ready(clip) }
        }
        .onDisappear {
            confirmTask?.cancel()
            confirmTask = nil
            if case .listening = state { playback.stop() }
        }
    }

    private func playerCard(clip: OwnerVoiceRecoveryClip, isConfirming: Bool) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(OwnerVoiceRecovery.confirmPrompt)
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("\(accessibilityPrefix).prompt")

            if let source = readAlongSource(for: clip) {
                ReadAlong(
                    source: source,
                    isDimmedBeforePlay: false,
                    isVoiceCard: true,
                    autoplays: autoplays,
                    showsSpeed: false,
                    transcriptFont: .clipTranscript,
                    wordRowSpacing: 6,
                    unlitStyle: AnyShapeStyle(colorScheme == .dark ? Palette.fg.opacity(0.66) : Palette.muted)
                )
                .id("\(clip.jobId)#\(clip.turnIndex)")
                .accessibilityIdentifier("\(accessibilityPrefix).player")
            }

            HStack(spacing: Metrics.Spacing.s) {
                Button(OwnerVoiceRecovery.confirmButtonLabel) { confirm(clip) }
                    .buttonStyle(.pill(.filled, size: .compact, isBusy: isConfirming, isCompactWidth: true))
                    .accessibilityIdentifier("\(accessibilityPrefix).confirm")
                Button(PhoneCopy.cancel) { cancel(clip) }
                    .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                    .disabled(isConfirming)
                    .accessibilityIdentifier("\(accessibilityPrefix).cancel")
            }
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tint)
    }

    private func readAlongSource(for clip: OwnerVoiceRecoveryClip) -> ReadAlongSource? {
        guard let uuid = clip.jobUUID, clip.isPlayable else { return nil }
        return ReadAlongSource(
            audio: .clip(uuid, from: clip.start, to: clip.end),
            text: clip.text,
            words: clip.timedWords.isEmpty ? nil : clip.timedWords
        )
    }

    private func confirm(_ clip: OwnerVoiceRecoveryClip) {
        guard case .listening = state else { return }
        playback.stop()
        state = .confirming(clip)
        let runConfirm: (@Sendable () async throws -> OwnerVoiceConfirmation)?
        if let confirmAction {
            runConfirm = { try await confirmAction(clip) }
        } else if let client = sync.client {
            runConfirm = {
                try await client.confirmOwnerVoiceSpan(
                    jobId: clip.jobId, turnIndex: clip.turnIndex, start: clip.start, end: clip.end)
            }
        } else {
            runConfirm = nil
        }
        guard let runConfirm else {
            Motion.animate(Motion.standard) { state = .hidden }
            return
        }
        confirmTask?.cancel()
        confirmTask = Task {
            let outcome = await OwnerVoiceRecovery.confirmWithSingleRetry(runConfirm)
            guard !Task.isCancelled else { return }
            Motion.animate(Motion.standard) { state = outcome }
        }
    }

    private func cancel(_ clip: OwnerVoiceRecoveryClip) {
        confirmTask?.cancel()
        confirmTask = nil
        playback.stop()
        Motion.animate(Motion.standard) {
            state = .ready(clip)
        }
    }
}
