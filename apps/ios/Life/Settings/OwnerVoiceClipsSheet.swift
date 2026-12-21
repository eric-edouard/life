import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// Parameters for presenting the owner-voice clip confirmation sheet through `OutsideThreadDoor`.
struct OwnerVoiceClipsPresentation {
    let clips: [OwnerVoiceCandidate]
    let initialExemplars: Int
    let confirm: @MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation
    let readStatus: @MainActor @Sendable () async throws -> OwnerVoiceStatus
    /// Called on close with the server-verified exemplar count, or `nil` when unverified so settings re-reads.
    let onFinished: @MainActor (Int?) -> Void
}

/// Walks through up to 8 pre-validated clean clips so the owner can confirm their voice.
/// Reuses `ReadAlong(isVoiceCard: true)` and global `PlaybackStore`, matching the "Who's this?" voice cards.
/// Refused or failed confirmations skip silently to the next clip; no error states surface in the flow.
struct OwnerVoiceClipsSheet: View {
    let presentation: OwnerVoiceClipsPresentation
    let close: () -> Void
    private let autoplays: Bool

    @Environment(PlaybackStore.self) private var playback
    @State private var session: OwnerVoiceClipSession
    @State private var confirmTask: Task<Void, Never>?
    @State private var hasReportedFinish = false

    init(
        presentation: OwnerVoiceClipsPresentation,
        initialSession: OwnerVoiceClipSession? = nil,
        autoplays: Bool = true,
        close: @escaping () -> Void
    ) {
        self.presentation = presentation
        self.autoplays = autoplays
        self.close = close
        _session = State(
            initialValue: initialSession
                ?? OwnerVoiceClipSession(
                    clips: presentation.clips, initialExemplars: presentation.initialExemplars))
    }

    var body: some View {
        ScrollView {
            stage
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.l)
                .frame(maxWidth: .infinity, alignment: .leading)
                .containerRelativeFrame(.vertical, alignment: .center)
        }
        .scrollBounceBehavior(.basedOnSize)
        .sheetBars {
            topBar
        } buttons: {
            buttons
        }
        .readingWidth()
        .background(Palette.sheet)
        .presentationBackground(Palette.sheet)
        .accessibilityIdentifier("ownerVoice.clipsSheet")
        .task(id: session.phase == .finishing) {
            guard session.phase == .finishing else { return }
            let latest = try? await presentation.readStatus()
            guard !Task.isCancelled else { return }
            Motion.animate(Motion.standard) { session.applyFinalStatus(latest) }
        }
        .onDisappear {
            confirmTask?.cancel()
            confirmTask = nil
            playback.stop()
            reportFinishedIfNeeded()
        }
    }

    private var topBar: some View {
        SheetHeader(
            title: session.phase == .clip || session.phase == .confirming ? session.progressLabel : nil,
            color: Palette.muted,
            font: .metaStrong
        ) {
            finishAndClose()
        }
    }

    @ViewBuilder private var stage: some View {
        switch session.phase {
        case .clip, .confirming:
            if let clip = session.currentClip, let source = readAlongSource(for: clip) {
                clipStage(clip, source: source)
                    .id(clip.id)
                    .appears(Motion.nextStep)
            }
        case .finishing:
            VStack(spacing: Metrics.Spacing.m) {
                Spinner()
                Text("Updating your voice samples…")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
            .frame(maxWidth: .infinity)
        case .finished:
            endStage
                .appears(Motion.nextStep)
        }
    }

    private func clipStage(_ clip: OwnerVoiceCandidate, source: ReadAlongSource) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text("Is this you?")
                    .font(.profileName)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                let heard = heardLine(for: clip)
                if !heard.isEmpty {
                    Text(heard)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .accessibilityIdentifier("ownerVoice.clips.meta")
                }
            }

            ReadAlong(
                source: source,
                isDimmedBeforePlay: false,
                isVoiceCard: true,
                autoplays: autoplays
            )
            .id(clip.id)
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card(Palette.tint)
            .accessibilityIdentifier("ownerVoice.clips.player")
        }
    }

    private var endStage: some View {
        let isReady = (session.totalExemplars ?? 0) >= OwnerVoiceStatus.readyExemplars
        return VStack(spacing: Metrics.Spacing.l) {
            Glyph(isReady ? .tick : .wave)
                .foregroundStyle(isReady ? Palette.ok : Palette.ai)
                .accessibilityHidden(true)
            Text(session.endHeadline)
                .font(.onboardingTitle)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("ownerVoice.clips.endHeadline")
            if let detail = session.endDetail {
                Text(detail)
                    .font(.onboardingLead)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("ownerVoice.clips.endDetail")
            }
        }
        .frame(maxWidth: .infinity)
        .multilineTextAlignment(.center)
    }

    @ViewBuilder private var buttons: some View {
        switch session.phase {
        case .clip, .confirming:
            let isConfirming = session.phase == .confirming
            VStack(spacing: Metrics.Spacing.s) {
                Button("Me") { confirmCurrent() }
                    .buttonStyle(.pill(.filled, size: .large, isBusy: isConfirming))
                    .accessibilityIdentifier("ownerVoice.clips.me")
                Button("Not me") {
                    playback.stop()
                    Motion.animate(Motion.standard) { session.markNotMe() }
                }
                .buttonStyle(.pill(.quiet, size: .large))
                .disabled(isConfirming)
                .accessibilityIdentifier("ownerVoice.clips.notMe")
                Button("Skip") {
                    playback.stop()
                    Motion.animate(Motion.standard) { session.skip() }
                }
                .font(.lineStrong)
                .foregroundStyle(Palette.muted)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                .contentShape(.rect)
                .disabled(isConfirming)
                .accessibilityIdentifier("ownerVoice.clips.skip")
            }
        case .finishing:
            EmptyView()
        case .finished:
            Button("Done") { finishAndClose() }
                .buttonStyle(.pill(.filled, size: .large))
                .accessibilityIdentifier("ownerVoice.clips.done")
        }
    }

    private func confirmCurrent() {
        guard let clip = session.beginConfirm() else { return }
        playback.stop()
        confirmTask?.cancel()
        confirmTask = Task {
            do {
                let reply = try await presentation.confirm(clip)
                guard !Task.isCancelled else { return }
                Motion.animate(Motion.standard) { session.finishConfirm(reply) }
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                Motion.animate(Motion.standard) { session.skipAfterFailure() }
            }
        }
    }

    private func finishAndClose() {
        confirmTask?.cancel()
        confirmTask = nil
        playback.stop()
        reportFinishedIfNeeded()
        close()
    }

    private func reportFinishedIfNeeded() {
        guard !hasReportedFinish else { return }
        hasReportedFinish = true
        presentation.onFinished(session.totalExemplars)
    }

    private func readAlongSource(for clip: OwnerVoiceCandidate) -> ReadAlongSource? {
        guard let timed = clip.readAlong else { return nil }
        return ReadAlongSource(
            audio: clip.jobUUID.map { .clip($0, from: clip.start, to: clip.end) },
            text: timed.text,
            words: timed.timedWords
        )
    }

    private func heardLine(for clip: OwnerVoiceCandidate) -> String {
        let day = Self.formatDay(clip.day)
        return day.isEmpty ? "" : "Heard \(day)"
    }

    private static func formatDay(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let parser = DateFormatter()
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.dateFormat = "yyyy-MM-dd"
        guard let date = parser.date(from: trimmed) else { return trimmed }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }
}
