import LifeUI
import LifeWire
import SwiftUI

/// A chat's voice note (§10.6) in its network's bubble: its words read along by the app's one player (`ReadAlong`), then
/// its translation, and at its foot its length (the time heard while it plays), its speed while it plays, and the
/// message's time (the owner, 23 Dec 2026: the words first, no waveform). Its word timings are read as it shows, so the
/// first tap on a word plays from it. Played from memory, never from disk.
struct VoiceNoteBubble: View {
    /// The note's file token (`form=playable` gives its m4a).
    let token: String
    /// Its length; 0 when the Mac sent none, then read off the note once it plays (`PlaybackStore.duration`).
    let durationMs: Int64
    /// `nil` until the Mac has transcribed it.
    let transcript: String?
    /// Why it has no words yet, or never will.
    var state: ChatMessage.Voice.State?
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
    /// What it says in his language.
    var translation: MessageTranslation?

    @State private var words: [[Int64]]?

    /// Its words are on their way: any other state is final.
    private var isComing: Bool {
        switch state {
        case .noSpeech, .failed, .unavailable, .notTranscribed, .ready: false
        case .pending, .unknown, nil: true
        }
    }
    private var waiting: String { isComing ? "Transcribing…" : state == .noSpeech ? "Nothing said" : "No transcript" }

    private var tone: BubbleTone { isMine ? .sent : .theirs }
    private var source: ReadAlongSource { .init(audio: .chatFile(token), text: transcript ?? "", words: words) }

    var body: some View {
        MessageBubble(tone: tone, look: look, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                ReadAlong(
                    source: source, isDimmedBeforePlay: false,
                    unlitStyle: look.ink(tone).opacity(Metrics.Opacity.dim), ink: look.ink(tone),
                    waiting: waiting, isComing: isComing, read: read, isInBubble: true)
                translation
                VoiceNoteFoot(id: token, durationMs: durationMs, ink: look.ink(tone), time: time)
            }
        }
        .overlay {
            messageHighlight(
                look.bubble(isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun), isHighlighted)
        }
        .messageSide(isMine: isMine)
        .task(id: transcript) { if transcript != nil { words = await loadWords() } }
    }
}

/// A voice note's foot: its length, or the time heard and its speed while it plays, and the message's time. Alone in
/// following the player, so nothing else redraws as it runs.
private struct VoiceNoteFoot: View {
    let id: String
    let durationMs: Int64
    let ink: Color
    let time: String?
    @Environment(PlaybackStore.self) private var playback
    @AppStorage(SpeedPill.key) private var speed: Double = 1

    private var isCurrent: Bool { playback.playingID == id }

    /// "0:42"; empty while neither its length nor its place is known.
    private var clock: String {
        let length = Double(durationMs) / 1000
        guard isCurrent || length > 0 else { return "" }
        let shown = isCurrent ? max(playback.heardPosition, 0) : length
        return Duration.seconds(shown).formatted(.time(pattern: .minuteSecond))
    }

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text(clock).monospacedDigit().contentTransition(.numericText())
            // Its room is always kept: Play moves nothing.
            SpeedPill(speed: $speed, ink: ink) { playback.setRate(Float($0)) }
                .padding(.vertical, -Metrics.Spacing.row)
                .opacity(isCurrent ? 1 : 0).disabled(!isCurrent).accessibilityHidden(!isCurrent)
                .motion(Motion.standard, value: isCurrent)
            Spacer(minLength: Metrics.Spacing.zero)
            if let time { Text(time).monospacedDigit() }
        }
        .font(.meta).foregroundStyle(ink.opacity(Metrics.Opacity.dim * 1.4))
    }
}
