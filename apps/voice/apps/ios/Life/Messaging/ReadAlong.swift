import LifeWire
import LifeUI
import SwiftUI
import Wire

/// A passage of what was said, only its words with a Play (owner, 26 Nov 2026: "the clip is only its words read
/// along"): a card's voice clip, or a chat's voice note (§10.6). While it plays, the words said so far are `fg` and the
/// ones to come `muted`: colour only, so no line moves. A tap on a word plays from it. Without word timings the words
/// show whole; without audio there is no Play.
struct ReadAlong: View {
    let source: ReadAlongSource
    /// Reads a chat note's bytes (`MessagingStore.readChatFile(token:form: .playable)`); a clip needs none.
    var read: ((String) async throws -> Data)?

    @Environment(PlaybackStore.self) private var playback
    @State private var isFetching = false
    @State private var failed = false
    @State private var fetch: Task<Void, Never>?

    private var id: String { source.playbackID }
    private var isCurrent: Bool { playback.playingID == id }
    private var isPlaying: Bool { isCurrent && playback.isPlaying }

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            if source.audio != nil { playButton }
            ReadAlongWords(source: source, isCurrent: isCurrent) { begin(at: $0) }
                .font(.body15).padding(.top, Metrics.Spacing.s)
        }
        .onDisappear {
            fetch?.cancel()
            if isCurrent { playback.stop() }
        }
    }

    private var playButton: some View {
        Button {
            if isPlaying { playback.pause() } else if isCurrent { playback.resume() } else { begin(at: 0) }
        } label: {
            Group {
                if isFetching {
                    Spinner(size: .small)
                } else if failed {
                    Image(systemName: "exclamationmark").font(.lineStrong)
                } else {
                    Image(systemName: isPlaying ? "pause.fill" : "play.fill").font(.lineStrong)
                }
            }
            .foregroundStyle(failed ? Palette.flag : Palette.fg)
            .frame(width: Metrics.Spacing.xl, height: Metrics.ratingMark)
            .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
        }
        .buttonStyle(.plain).disabled(isFetching)
        .accessibilityLabel(
            isFetching
                ? "Loading the recording"
                : failed ? "Couldn’t load it. Try again" : isPlaying ? GlanceCopy.pause : GlanceCopy.play
        )
    }

    private func begin(at seconds: Double) {
        guard !isFetching else { return }
        isFetching = true
        failed = false
        fetch = Task {
            let played = await playback.play(source, at: seconds, id: id, read: read)
            isFetching = false
            if !Task.isCancelled, !played { failed = true }
        }
    }
}

/// A read-along's words, lit as they are heard (`litWord(at:)` on the player's heard position); a tap on one calls
/// `seek` with its time when there is audio. Its font and the lit and unlit colours are the caller's: a card's page
/// colours, or a bubble's ink.

extension ReadAlongSource {
    /// Which recording plays (`PlaybackStore.playingID`): a clip's job and span start, a note's file token.
    var playbackID: String {
        switch audio {
        case .clip(let job, let from, _): "\(job.uuidString)-\(from)"
        case .chatFile(let token): token
        case nil: ""
        }
    }
}
