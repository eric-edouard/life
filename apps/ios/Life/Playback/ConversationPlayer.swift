import LifeUI
import ServerAPI
import SwiftUI

/// A cited recorded conversation's Play, its length and speed: its spans of its jobs' audio
/// (`RecordedConversation.spans`) one after another, each job's file fetched as the one before ends (`ClipAudio`), at
/// the speed picked for this conversation (`SpeedPill`).
internal struct ConversationPlayer: View {
    private static let secondsInAnHour: Double = 3_600

    internal let conversation: UUID
    internal let spans: [RecordingSpan]

    @Environment(PlaybackStore.self) private var playback
    @Environment(SyncStore.self) private var sync
    @State private var speed: Double = 1
    @State private var isFetching = false
    @State private var failed = false
    @State private var fetch: Task<Void, Never>?
    @State private var currentSpanIndex = 0
    @State private var scrubbingSeconds: Double?

    private var id: String { "conversation-\(conversation.uuidString)" }
    private var isCurrent: Bool { playback.playingID == id }
    private var isPlaying: Bool { isCurrent && playback.isPlaying }
    private var totalSeconds: Double { spans.reduce(0) { $0 + max(0, $1.end - $1.start) } }

    private var elapsedSeconds: Double {
        if let scrubbingSeconds { return scrubbingSeconds }
        guard isCurrent, spans.indices.contains(currentSpanIndex) else { return 0 }
        let prefix = spans[..<currentSpanIndex].reduce(0) { $0 + max(0, $1.end - $1.start) }
        let span = spans[currentSpanIndex]
        let spanLength = max(0, span.end - span.start)
        let inSpan = min(max(playback.position - span.start, 0), spanLength)
        return min(prefix + inSpan, totalSeconds)
    }

    private func formatTime(_ seconds: Double) -> String {
        let pattern: Duration.TimeFormatStyle.Pattern =
            totalSeconds >= Self.secondsInAnHour ? .hourMinuteSecond : .minuteSecond
        return Duration.seconds(max(0, seconds)).formatted(.time(pattern: pattern))
    }

    private var timeLabel: String {
        if isCurrent || scrubbingSeconds != nil {
            return "\(formatTime(elapsedSeconds)) / \(formatTime(totalSeconds))"
        }
        return formatTime(totalSeconds)
    }

    internal var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(alignment: .center, spacing: Metrics.Spacing.m) {
                playButton
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    Text(PhoneCopy.theRecording).font(.line).fontWeight(.semibold).foregroundStyle(Palette.fg)
                    Text(timeLabel).font(.meta).monospacedDigit().foregroundStyle(Palette.muted)
                }
                Spacer(minLength: Metrics.Spacing.zero)
                SpeedPill(speed: $speed) { if isCurrent { playback.setRate(Float($0)) } }
            }
            if totalSeconds > 0 {
                Slider(
                    value: Binding(
                        get: { elapsedSeconds },
                        set: { scrubbingSeconds = $0 }
                    ),
                    in: 0...totalSeconds,
                    onEditingChanged: { editing in
                        if !editing, let target = scrubbingSeconds {
                            scrubbingSeconds = nil
                            seek(to: target)
                        }
                    }
                )
                .tint(Palette.fg)
                .padding(.horizontal, Metrics.Spacing.s)
                .padding(.bottom, Metrics.Spacing.xs)
            }
        }
        .padding(.horizontal, Metrics.Spacing.s)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tint)
        .onChange(of: id) {
            speed = 1
            currentSpanIndex = 0
            scrubbingSeconds = nil
        }
        .onDisappear {
            fetch?.cancel()
            if isCurrent { playback.stop() }
        }
    }

    private var playButton: some View {
        Button {
            if isPlaying {
                playback.pause()
            } else if isCurrent {
                playback.resume()
            } else {
                play(from: 0)
            }
        } label: {
            mark
                .foregroundStyle(failed ? Palette.flag : Palette.fg)
                .frame(width: Metrics.Spacing.xl, height: Metrics.ratingMark)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                // The whole target takes the tap, not only the mark's outline (a plain button's default).
                .contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(isFetching)
        .accessibilityLabel(
            isFetching
                ? PhoneCopy.loadingTheRecording
                : failed ? PhoneCopy.couldntLoadTheRecording : isPlaying ? GlanceCopy.pause : GlanceCopy.play)
    }

    @ViewBuilder private var mark: some View {
        if isFetching {
            Spinner(size: .small)
        } else if failed {
            Glyph(.alert, size: Metrics.Chat.badge)
        } else {
            Glyph(isPlaying ? .pause : .play, size: Metrics.Chat.badge)
        }
    }

    /// Seeks to `targetSeconds` across the conversation's spans.
    private func seek(to targetSeconds: Double) {
        let clamped = min(max(targetSeconds, 0), totalSeconds)
        var offset = 0.0
        for (index, span) in spans.enumerated() {
            let spanLength = max(0, span.end - span.start)
            if clamped <= offset + spanLength || index == spans.count - 1 {
                let inSpan = min(max(clamped - offset, 0), spanLength)
                if isCurrent, currentSpanIndex == index {
                    playback.seek(to: span.start + inSpan)
                } else {
                    play(from: index, offset: inSpan)
                }
                return
            }
            offset += spanLength
        }
    }

    /// Plays span `index` from `offset` seconds into it and, once it ends, the next; nothing once folded away or past the last span.
    private func play(from index: Int, offset: Double = 0) {
        guard spans.indices.contains(index), !isFetching else { return }
        let span = spans[index]
        let clampedOffset = min(max(offset, 0), max(0, span.end - span.start))
        let holder: String? = playback.playingID
        currentSpanIndex = index
        isFetching = true
        failed = false
        fetch = Task {
            let file = await ClipAudio.file(span.job, client: sync.client)
            isFetching = false
            // It takes over what held the player at his tap, playing or paused; what he starts while the file loads stays.
            guard !Task.isCancelled, playback.playingID == nil || playback.playingID == holder else { return }
            guard let file else {
                failed = true
                return
            }
            let isPlayed = playback.play(
                file, from: span.start + clampedOffset, for: max(0, span.end - span.start - clampedOffset), id: id
            ) {
                play(from: index + 1)
            }
            if isPlayed { playback.setRate(Float(speed)) } else { failed = true }
        }
    }
}
