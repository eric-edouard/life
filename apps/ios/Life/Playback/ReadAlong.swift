import LifeWire
import LifeUI
import SwiftUI

/// A passage of what was said, only its words with a Play (owner, 26 Nov 2026: "the clip is only its words read
/// along"): a card's voice clip, or a chat's voice note (§10.6). While it plays, the words said so far are `fg` and the
/// ones to come `muted`: colour only, so no line moves. A tap on a word plays from it. Without word timings the words
/// show whole; without audio there is no Play. Under Play, its speed (`SpeedPill`, remembered across clips). The app's one
/// way to hear words: a chat's voice note is this in its bubble (`VoiceNoteBubble`).
struct ReadAlong: View {
    let source: ReadAlongSource
    /// Keep unplayed words readable silently without tapping Play (voice naming cards, SHARED-RULES §10).
    var isDimmedBeforePlay = true
    /// Circular 44 pt Play disc with inline playback progress and controls beside the transcript.
    var isVoiceCard = false
    /// Show the playback speed pill (`1×`); short confirmation clips omit it.
    var showsSpeed = true
    /// Optional transcript typography override; defaults to `.threadBody` (voice card) or `.body15`.
    var transcriptFont: TypeStep?
    /// Vertical spacing between wrapped word rows in `ReadAlongWords`.
    var wordRowSpacing: CGFloat = 0
    /// Ink for upcoming (unspoken) words; callers can lift contrast on dark surfaces while keeping the lit highlight.
    var unlitStyle: Color = Palette.muted
    /// Ink for the words said and Play's mark: the bubble's own in a chat.
    var ink: Color = Palette.fg
    /// What stands in for its words while there are none ("Transcribing…").
    var waiting: String?
    /// Its words are still coming: what stands in for them shimmers.
    var isComing = true
    /// Optional action to cycle to another clip of the same voice.
    var anotherMoment: (() -> Void)?
    /// Reads a chat note's bytes (`MessagingStore.readChatFile(token:form: .playable)`); a clip needs none.
    var read: ((String) async throws -> Data)?
    /// In a chat's bubble: Play on the first line, no speed under it.
    var isInBubble = false

    @Environment(PlaybackStore.self) private var playback
    @AppStorage(SpeedPill.key) private var speed: Double = 1
    @State private var isFetching = false
    @State private var failed = false
    @State private var fetch: Task<Void, Never>?

    private var id: String { source.playbackID }
    private var isCurrent: Bool { playback.playingID == id }
    private var isPlaying: Bool { isCurrent && playback.isPlaying }
    private var clipDuration: Double? {
        if case .clip(_, let from, let to) = source.audio, to > from { return to - from }
        return playback.duration
    }
    private var progressFraction: Double {
        guard isCurrent, let duration = clipDuration, duration > 0 else { return 0 }
        return min(1, max(0, (playback.heardPosition - source.start) / duration))
    }

    var body: some View {
        HStack(alignment: .top, spacing: isInBubble ? Metrics.Spacing.s : Metrics.Spacing.m) {
            if source.audio != nil {
                if isVoiceCard || isInBubble {
                    playButton
                } else {
                    VStack(spacing: Metrics.Spacing.zero) {
                        playButton
                        SpeedPill(speed: $speed) { if isCurrent { playback.setRate(Float($0)) } }
                    }
                }
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if isVoiceCard, let before = source.before, !before.text.isEmpty {
                    precedingLine(before)
                }

                Group {
                    if let waiting, source.text.isEmpty {
                        // A status, not words: muted and small.
                        Group {
                            if isComing { ShimmerText(text: Text(waiting)) } else { Text(waiting) }
                        }
                        .font(.line).foregroundStyle(unlitStyle).transition(.opacity)
                    } else {
                        ReadAlongWords(
                            source: source,
                            isCurrent: isCurrent,
                            isDimmedBeforePlay: isDimmedBeforePlay,
                            lit: ink,
                            unlit: unlitStyle,
                            rowSpacing: wordRowSpacing
                        ) { begin(at: $0) }
                        .font(transcriptFont ?? (isVoiceCard ? .threadBody : .body15))
                        .transition(.opacity)
                    }
                }
                .padding(
                    .top,
                    isVoiceCard ? Metrics.Spacing.optical : isInBubble ? Metrics.Spacing.compact : Metrics.Spacing.s
                )
                .motion(Motion.standard, value: source.text.isEmpty)

                if isVoiceCard, isCurrent {
                    Rectangle()
                        .fill(Palette.tint)
                        .frame(height: Metrics.Spacing.optical)
                        .overlay(alignment: .leading) {
                            Rectangle()
                                .fill(Palette.fg)
                                .scaleEffect(x: progressFraction, anchor: .leading)
                        }
                        .clipShape(.rect(cornerRadius: Metrics.Radius.pill))
                        .accessibilityHidden(true)
                }

                if isVoiceCard, (showsSpeed && source.audio != nil) || anotherMoment != nil {
                    HStack(spacing: Metrics.Spacing.m) {
                        if showsSpeed, source.audio != nil {
                            SpeedPill(speed: $speed) { if isCurrent { playback.setRate(Float($0)) } }
                        }
                        if let anotherMoment {
                            Button("Another moment", action: anotherMoment)
                                .font(.line).fontWeight(.semibold).foregroundStyle(Palette.muted)
                                .frame(minHeight: Metrics.tapTarget)
                                .contentShape(.rect)
                                .identified(AID.voicesAnother)
                        }
                    }
                }
            }
            .frame(maxWidth: isInBubble ? nil : .infinity, alignment: .leading)
        }
        .onDisappear {
            fetch?.cancel()
            if isCurrent { playback.stop() }
        }
    }

    private func precedingLine(_ before: RequestForOwner.Clip.Before) -> some View {
        let line: Text =
            if let by = before.by, !by.isEmpty {
                Text("\(Text("\(by):").fontWeight(.semibold)) \(before.text)")
            } else {
                Text(before.text)
            }
        return
            line
            .font(.line)
            .foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var playButton: some View {
        Button {
            if isPlaying { playback.pause() } else if isCurrent { playback.resume() } else { begin(at: 0) }
        } label: {
            ZStack {
                // One mark that turns into the next, never two swapped.
                (failed
                    ? Image(systemName: "exclamationmark") : Image(systemName: isPlaying ? "pause.fill" : "play.fill"))
                    .contentTransition(.symbolEffect(.replace.downUp))
                    .font(.lineStrong).accessibilityHidden(true)
                    .opacity(isFetching ? 0 : 1)
                if isFetching { Spinner(size: .small).transition(.opacity) }
            }
            .motion(Motion.standard, value: isPlaying)
            .motion(Motion.standard, value: failed)
            // A recording that is there at once shows no spinner.
            .animation(Motion.standard.delay(isFetching ? 0.25 : 0), value: isFetching)
            .foregroundStyle(failed ? Palette.flag : ink)
            .frame(width: disc, height: disc)
            .background(
                isVoiceCard ? Palette.glass : isInBubble ? ink.opacity(Metrics.Opacity.wash) : .clear, in: .circle
            )
            // In a bubble the disc is small and its target reaches past it.
            .contentShape(.circle.inset(by: (disc - Metrics.tapTarget) / 2))
        }
        .buttonStyle(.plain).disabled(isFetching)
        .accessibilityLabel(
            isFetching
                ? PhoneCopy.loadingTheRecording
                : failed ? PhoneCopy.couldntLoadTheRecording : isPlaying ? GlanceCopy.pause : GlanceCopy.play
        )
    }

    private var disc: CGFloat { isInBubble ? Metrics.VoiceNote.playDisc : Metrics.tapTarget }

    private func begin(at seconds: Double) {
        guard !isFetching else { return }
        isFetching = true
        failed = false
        fetch = Task {
            let played = await playback.play(source, at: seconds, id: id, read: read)
            isFetching = false
            guard !Task.isCancelled else {
                // Gone while it loaded: nothing plays with no control on screen.
                if played, isCurrent { playback.stop() }
                return
            }
            if played { playback.setRate(Float(speed)) } else { failed = true }
        }
    }
}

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
