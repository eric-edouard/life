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

    private var id: String { "conversation-\(conversation.uuidString)" }
    private var isCurrent: Bool { playback.playingID == id }
    private var isPlaying: Bool { isCurrent && playback.isPlaying }
    private var length: String {
        let seconds = spans.reduce(0) { $0 + $1.end - $1.start }
        let pattern: Duration.TimeFormatStyle.Pattern =
            seconds >= Self.secondsInAnHour ? .hourMinuteSecond : .minuteSecond
        return Duration.seconds(seconds).formatted(.time(pattern: pattern))
    }

    internal var body: some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.m) {
            playButton
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(PhoneCopy.theRecording).font(.line).fontWeight(.semibold).foregroundStyle(Palette.fg)
                Text(length).font(.meta).monospacedDigit().foregroundStyle(Palette.muted)
            }
            Spacer(minLength: Metrics.Spacing.zero)
            SpeedPill(speed: $speed) { if isCurrent { playback.setRate(Float($0)) } }
        }
        .padding(.horizontal, Metrics.Spacing.s)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tint)
        .onChange(of: id) { speed = 1 }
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

    /// Plays span `index` and, once it ends, the next; nothing once he folded it away or past the last span.
    private func play(from index: Int) {
        guard spans.indices.contains(index), !isFetching else { return }
        let span = spans[index]
        let holder: String? = playback.playingID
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
            let isPlayed = playback.play(file, from: span.start, for: span.end - span.start, id: id) {
                play(from: index + 1)
            }
            if isPlayed { playback.setRate(Float(speed)) } else { failed = true }
        }
    }
}
