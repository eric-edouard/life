import LifeWire
import LifeUI
import SwiftUI

/// A chat's voice note (§10.6) in its network's bubble: Play or Pause, a waveform drawn from its length alone (no levels
/// are sent), its length or time heard and its speed (1×, 1.5×, 2×); under them "Couldn’t play" when it didn't, its
/// transcript ("Transcribing…" while the Mac has none) and the message's time.
/// On the first play its word timings load, and then the words light as they are heard and a tap on one plays from it;
/// without timings the words show whole. Played from memory by the app's one player (`PlaybackStore`), never from disk.
struct VoiceNoteBubble: View {
    /// The note's file token (`form=playable` gives its m4a).
    let token: String
    /// Its length; 0 when the Mac sent none, then read off the note once it plays (`PlaybackStore.duration`).
    let durationMs: Int64
    /// `nil` until the Mac has transcribed it.
    let transcript: String?
    let look: ChatLook
    var isMine = false
    var isFirstOfRun = true
    var isLastOfRun = true
    /// Reads the note's bytes (`MessagingStore.readChatFile(token:form: .playable)`).
    let read: (String) async throws -> Data
    /// Its word timings (contract `TimedWords`), `nil` when it has none.
    let loadWords: () async -> [[Int64]]?
    /// "21:04", at its foot as on every bubble.
    var time: String?
    /// Flashes a soft tint clipped strictly to this voice bubble's shape after a quote jump.
    internal var isHighlighted: Bool = false

    @Environment(PlaybackStore.self) private var playback
    @State private var words: [[Int64]]?
    @State private var hasAskedWords = false
    @State private var speed: Float = 1
    @State private var isFetching = false
    @State private var failed = false
    @State private var fetch: Task<Void, Never>?

    private var source: ReadAlongSource { .init(audio: .chatFile(token), text: transcript ?? "", words: words) }
    private var isCurrent: Bool { playback.playingID == source.playbackID }
    private var isPlaying: Bool { isCurrent && playback.isPlaying }
    private var seconds: Double {
        durationMs > 0 ? Double(durationMs) / 1000 : isCurrent ? playback.duration ?? 0 : 0
    }
    private var heard: Double {
        guard isCurrent else { return 0 }
        let position = max(playback.heardPosition, 0)
        return seconds > 0 ? min(position, seconds) : position
    }

    /// "0:42": heard while it plays, else its length; "-:--" while neither is known.
    private var clock: String {
        let shown = isCurrent ? heard : seconds
        return isCurrent || seconds > 0 ? Duration.seconds(shown).formatted(.time(pattern: .minuteSecond)) : "-:--"
    }

    var body: some View {
        MessageBubble(tone: isMine ? .sent : .theirs, look: look, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun)
        {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                    playButton
                    NoteWaveform(seconds: seconds, heard: seconds > 0 ? heard / seconds : 0)
                        .layoutPriority(-1)
                    // Its length while still, the time heard while it plays; its slot always held, so Play never
                    // widens the bubble or wraps onto two lines.
                    Text("00:00").hidden().accessibleLineLimit().fixedSize()
                        .overlay(alignment: .trailing) {
                            Text(clock).accessibleLineLimit().fixedSize().contentTransition(.numericText())
                        }
                        .font(.meta).monospacedDigit()
                    speedButton
                }
                .accessibilityElement(children: .contain)
                if failed {
                    Text("Couldn’t play").font(.meta).foregroundStyle(Palette.muted).transition(.opacity)
                }
                if let transcript {
                    // Whole while still; playing, the words heard in full ink and the rest in the second.
                    ReadAlongWords(
                        source: source, isCurrent: isCurrent, lit: AnyShapeStyle(.primary),
                        unlit: isCurrent ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary)
                    ) { begin(at: $0) }
                    .transition(.opacity)
                    .accessibilityLabel(transcript)
                } else {
                    // A status, not words: muted and small.
                    ShimmerText(text: Text("Transcribing…")).font(.meta).foregroundStyle(.secondary)
                        .transition(.opacity)
                }
                // Its time inside the bubble, in its own slot at the foot (iMessage's), never a bubble of its own.
                if let time {
                    Text(time).font(.meta).monospacedDigit().opacity(Metrics.Opacity.dim * 1.4)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .motion(Motion.standard, value: transcript == nil)
            .motion(Motion.standard, value: failed)
        }
        .font(.line)
        .overlay {
            messageHighlight(
                look.bubble(isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun), isHighlighted)
        }
        .messageSide(isMine: isMine)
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
                } else {
                    // The bubble's ink as the disc, the mark in the page's colour or the sent fill (`ChatColoursTests`).
                    Glyph(isPlaying ? .pause : .play, size: Metrics.Chat.badge)
                        .foregroundStyle(isMine ? look.sent : AnyShapeStyle(Palette.on))
                }
            }
            .frame(width: Metrics.VoiceNote.playDisc, height: Metrics.VoiceNote.playDisc)
            .background(look.ink(isMine ? .sent : .theirs), in: .circle)
            .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
        }
        .buttonStyle(.plain).disabled(isFetching)
        .accessibilityLabel(
            isFetching
                ? "Loading the voice message"
                : failed ? "Couldn’t play. Try again" : isPlaying ? GlanceCopy.pause : GlanceCopy.play)
    }

    private var speedButton: some View {
        Button {
            speed = speed == 1 ? 1.5 : speed == 1.5 ? 2 : 1
            if isCurrent { playback.setRate(speed) }
        } label: {
            Text(speed.formatted() + "×").font(.metaStrong).monospacedDigit().accessibleLineLimit().fixedSize()
                .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs)
                .pillFill(look.quoteTint)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Speed \(speed.formatted()) times")
    }

    /// The play disc: lighter than a file's, next to the waveform (UI review, 9 Dec).
    /// Plays from `at` seconds in (a seek when it already plays), and loads the word timings once, beside it.
    private func begin(at seconds: Double) {
        guard !isFetching else { return }
        if !hasAskedWords {
            hasAskedWords = true
            Task { words = await loadWords() }
        }
        isFetching = !isCurrent
        failed = false
        fetch = Task {
            let played = await playback.play(source, at: seconds, id: source.playbackID, read: read)
            isFetching = false
            guard !Task.isCancelled else { return }
            if played { playback.setRate(speed) } else { failed = true }
        }
    }
}

/// A note's waveform from its length alone: about two bars a second (12 to 28), their heights a fixed pattern seeded by
/// the length, so a note always looks the same; the heard part in full ink, the rest in the second.
private struct NoteWaveform: View {
    private static let compactExtraBars: Int = 6

    let seconds: Double
    /// 0 to 1.
    let heard: Double

    var body: some View {
        let count: Int = min(
            max(Int(seconds * Double(Metrics.VoiceNote.barsPerSecond)), Metrics.VoiceNote.minBars),
            Metrics.VoiceNote.maxBars)
        ViewThatFits(in: .horizontal) {
            bars(count)
            bars(min(count, Metrics.VoiceNote.minBars + Self.compactExtraBars))
            bars(Metrics.VoiceNote.minBars)
        }
        .frame(height: Metrics.Spacing.xl)
        .accessibilityElement()
        .accessibilityLabel("Played")
        .accessibilityValue(heard.formatted(.percent.precision(.fractionLength(0))))
    }

    private func bars(_ count: Int) -> some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.optical) {
            ForEach(0..<count, id: \.self) { index in
                Capsule()
                    .fill(Double(index) < heard * Double(count) ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
                    .frame(
                        width: Metrics.VoiceNote.waveformBar,
                        height: Metrics.Spacing.s + Metrics.VoiceNote.waveformAmplitude
                            * Self.level(index, seed: seconds))
            }
        }
    }

    /// A bar's height, 0 to 1: two slow waves, so neighbours rise and fall together as speech does.
    private static func level(_ index: Int, seed: Double) -> Double {
        let x: Double = Double(index) + seed
        return (abs(sin(x * 0.9)) * 0.6 + abs(sin(x * 2.3 + 1)) * 0.4)
    }
}
