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
    @State private var notKept = false
    @State private var failed = false
    @State private var fetch: Task<Void, Never>?
    @State private var currentSpanIndex = 0
    @State private var scrubTime: Double?

    private var id: String { "conversation-\(conversation.uuidString)" }
    private var isCurrent: Bool { playback.playingID == id }
    private var isPlaying: Bool { isCurrent && playback.isPlaying }
    private var totalDuration: Double { spans.reduce(0) { $0 + max(0, $1.end - $1.start) } }

    private var elapsed: Double {
        guard isCurrent, spans.indices.contains(currentSpanIndex) else { return 0 }
        let span = spans[currentSpanIndex]
        let spanElapsed = min(max(playback.position - span.start, 0), max(0, span.end - span.start))
        return min(spanOffset(at: currentSpanIndex) + spanElapsed, totalDuration)
    }

    private var displayedElapsed: Double { scrubTime ?? elapsed }

    private func formattedTime(_ seconds: Double) -> String {
        let pattern: Duration.TimeFormatStyle.Pattern =
            totalDuration >= Self.secondsInAnHour ? .hourMinuteSecond : .minuteSecond
        return Duration.seconds(max(0, seconds)).formatted(.time(pattern: pattern))
    }

    private func spanOffset(at index: Int) -> Double {
        spans.prefix(index).reduce(0) { $0 + max(0, $1.end - $1.start) }
    }

    private var timeLine: String {
        isCurrent || scrubTime != nil
            ? "\(formattedTime(displayedElapsed)) / \(formattedTime(totalDuration))"
            : formattedTime(totalDuration)
    }

    internal var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if notKept {
                AudioNotKept()
            } else {
                HStack(alignment: .center, spacing: Metrics.Spacing.m) {
                    playButton
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        Text(PhoneCopy.theRecording).font(.line).fontWeight(.semibold).foregroundStyle(Palette.fg)
                        Text(timeLine).font(.meta).monospacedDigit().foregroundStyle(Palette.muted)
                    }
                    Spacer(minLength: Metrics.Spacing.zero)
                    SpeedPill(speed: $speed) { if isCurrent { playback.setRate(Float($0)) } }
                }
                if totalDuration > 0 {
                    Slider(
                        value: Binding(get: { displayedElapsed }, set: { scrubTime = $0 }),
                        in: 0...totalDuration,
                        onEditingChanged: { editing in
                            if !editing, let target = scrubTime {
                                scrubTime = nil
                                seek(to: target)
                            }
                        }
                    )
                    .tint(Palette.fg)
                    .accessibilityLabel(PhoneCopy.theRecording)
                    .accessibilityValue(timeLine)
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.s)
        .padding(.vertical, Metrics.Spacing.xs)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tint)
        .onChange(of: id) {
            fetch?.cancel()
            isFetching = false
            notKept = false
            speed = 1
            currentSpanIndex = 0
            scrubTime = nil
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

    /// Seeks to `targetSeconds` within the conversation, jumping directly inside the active span when possible.
    private func seek(to targetSeconds: Double) {
        guard !spans.isEmpty else { return }
        let clamped = min(max(targetSeconds, 0), totalDuration)
        var remaining = clamped
        var targetIndex = spans.count - 1
        var offsetInSpan = max(0, spans[targetIndex].end - spans[targetIndex].start)
        for (index, span) in spans.enumerated() {
            let spanLength = max(0, span.end - span.start)
            if remaining <= spanLength || index == spans.count - 1 {
                targetIndex = index
                offsetInSpan = min(remaining, spanLength)
                break
            }
            remaining -= spanLength
        }
        if isCurrent, targetIndex == currentSpanIndex {
            playback.seek(to: spans[targetIndex].start + offsetInSpan)
            return
        }
        fetch?.cancel()
        isFetching = false
        play(from: targetIndex, offset: offsetInSpan)
    }

    /// Plays span `index` from `offset` seconds in and, once it ends, the next; nothing once folded away or past the last span.
    private func play(from index: Int, offset: Double = 0) {
        guard spans.indices.contains(index), !isFetching else { return }
        let span = spans[index]
        let spanLength = max(0, span.end - span.start)
        let clampedOffset = min(max(offset, 0), spanLength)
        let start = span.start + clampedOffset
        let length = max(0, span.end - start)
        let holder: String? = playback.playingID
        isFetching = true
        failed = false
        fetch = Task {
            let file: URL?
            do { file = try await ClipAudio.file(span.job, client: sync.client) } catch ServerClient.ClientError.server(
                404, _, _)
            {
                guard !Task.isCancelled else { return }
                if isCurrent { playback.stop() }
                isFetching = false
                notKept = true
                return
            } catch { file = nil }
            guard !Task.isCancelled else { return }
            isFetching = false
            // It takes over what held the player at his tap, playing or paused; what he starts while the file loads stays.
            guard playback.playingID == nil || playback.playingID == holder else { return }
            guard let file else {
                failed = true
                return
            }
            currentSpanIndex = index
            let isPlayed = playback.play(file, from: start, for: length, id: id) {
                play(from: index + 1)
            }
            if isPlayed { playback.setRate(Float(speed)) } else { failed = true }
        }
    }
}

struct AudioNotKept: View {
    var body: some View {
        Text("Audio not kept").font(.line).foregroundStyle(Palette.muted)
    }
}
