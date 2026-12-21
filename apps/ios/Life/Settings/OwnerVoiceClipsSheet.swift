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

/// Walks through up to 8 clips of recent missed requests so the owner can confirm their own voice.
/// Reuses `ReadAlong` (the "Who's this?" clip player) with autoplay enabled per clip.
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
        content
            .sheetScroll {
                SheetHeader(title: headerTitle) { finishAndClose() }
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

    private var headerTitle: String? {
        switch session.phase {
        case .finishing, .finished: nil
        case .clip, .confirming, .refused: "Is this you?"
        }
    }

    @ViewBuilder private var content: some View {
        switch session.phase {
        case .clip, .confirming, .refused:
            if let clip = session.currentClip {
                clipContent(clip)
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
            .padding(.vertical, Metrics.Spacing.xxl)
        case .finished:
            endContent
                .appears(Motion.nextStep)
        }
    }

    private func clipContent(_ clip: OwnerVoiceCandidate) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text(metadataLine(for: clip))
                .font(.line)
                .foregroundStyle(Palette.muted)
                .accessibilityIdentifier("ownerVoice.clips.meta")

            ReadAlong(
                source: readAlongSource(for: clip),
                isDimmedBeforePlay: false,
                isVoiceCard: true,
                autoplays: autoplays,
                audioOnlyLabel: durationLabel(for: clip)
            )
            .id(clip.id)
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card(Palette.tint)
            .accessibilityIdentifier("ownerVoice.clips.player")

            if case .refused(let reason) = session.phase {
                HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                    Glyph(.alert)
                        .foregroundStyle(Palette.flag)
                        .accessibilityHidden(true)
                    Text(reason)
                        .font(.line)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(Metrics.Spacing.l)
                .frame(maxWidth: .infinity, alignment: .leading)
                .card(Palette.tile)
                .accessibilityIdentifier("ownerVoice.clips.refusal")
                .appears(Motion.fade)
            }
        }
        .motion(Motion.standard, value: session.phase)
    }

    private var endContent: some View {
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
        .padding(.vertical, Metrics.Spacing.xl)
    }

    @ViewBuilder private var buttons: some View {
        switch session.phase {
        case .clip, .confirming:
            let isConfirming = session.phase == .confirming
            VStack(spacing: Metrics.Spacing.s) {
                Button("Me") { confirmCurrent() }
                    .buttonStyle(.pill(.filled, size: .large, isBusy: isConfirming))
                    .accessibilityIdentifier("ownerVoice.clips.me")
                HStack(spacing: Metrics.Spacing.s) {
                    Button("Not me") {
                        playback.stop()
                        Motion.animate(Motion.standard) { session.markNotMe() }
                    }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .disabled(isConfirming)
                    .accessibilityIdentifier("ownerVoice.clips.notMe")

                    Button("Skip") {
                        playback.stop()
                        Motion.animate(Motion.standard) { session.skip() }
                    }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .disabled(isConfirming)
                    .accessibilityIdentifier("ownerVoice.clips.skip")
                }
            }
        case .refused:
            Button(session.hasMoreClips ? "Next clip" : "Done") {
                playback.stop()
                Motion.animate(Motion.standard) { session.advanceAfterRefusal() }
            }
            .buttonStyle(.pill(.filled, size: .large))
            .accessibilityIdentifier("ownerVoice.clips.next")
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
                Motion.animate(Motion.standard) {
                    session.failConfirm("Couldn’t confirm this clip right now. Try again in a moment.")
                }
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

    private func readAlongSource(for clip: OwnerVoiceCandidate) -> ReadAlongSource {
        ReadAlongSource(
            audio: clip.jobUUID.map { .clip($0, from: clip.start, to: clip.end) },
            text: clip.text ?? "",
            words: clip.words
        )
    }

    private func durationLabel(for clip: OwnerVoiceCandidate) -> String {
        let seconds = Int(clip.duration.rounded())
        return seconds > 0 ? "Listen to clip · \(seconds) s" : "Listen to clip"
    }

    private func metadataLine(for clip: OwnerVoiceCandidate) -> String {
        var parts: [String] = []
        if let progress = session.progressLabel { parts.append(progress) }
        let formattedDay = Self.formatDay(clip.day)
        if !formattedDay.isEmpty { parts.append(formattedDay) }
        return parts.joined(separator: " · ")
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
