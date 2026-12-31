import LifeTransport
import LifeUI
import SwiftUI

/// Live voice bar drawn inside `ComposerGlass` above everything else in `AskField`:
/// live words (his in `fg`, Life's in `ai`, `restingWords` in `muted` while there are none, last lines kept in view),
/// 24 level bars that move only while someone speaks, the voice's own settings, mute, and end.
struct LiveVoiceBar: View {
    private static let wordsMaxHeight: CGFloat = 98
    private static let slashSize: CGFloat = 20

    let speaker: LiveVoiceSession.Speaker
    let speaking: LiveVoiceSession.Speaker
    let words: String
    /// Said while there are no words (`LiveVoiceSession.restingWords`).
    var restingWords = "Listening"
    let level: Float
    let isMuted: Bool
    var isOpen = true
    /// Opens the page of the plugin he talks through.
    var openSettings: (() -> Void)?
    let toggleMute: () -> Void
    let end: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var maxWordsHeight: CGFloat {
        dynamicTypeSize.isAccessibilitySize ? 140 : Self.wordsMaxHeight
    }

    private var shownWords: String {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? restingWords : trimmed
    }

    private var wordsColor: Color {
        if words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return Palette.muted
        }
        switch speaker {
        case .idle: return Palette.muted
        case .you: return Palette.fg
        case .ai: return Palette.ai
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            LiveVoiceWords(shownWords, ink: wordsColor, isOpen: isOpen, maxHeight: maxWordsHeight)
                // As far from the pill's top as the field's words are from its bottom.
                .padding(.top, Metrics.Spacing.m)
                .padding(.horizontal, Metrics.Spacing.l)
                .accessibilityIdentifier(AID.liveVoiceWords)

            HStack(spacing: Metrics.Spacing.s) {
                LiveVoiceLevelBars(
                    speaker: speaking,
                    isMuted: isMuted,
                    level: level,
                    reduceMotion: reduceMotion
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityHidden(true)

                if let openSettings {
                    Button {
                        Haptics.play(.light)
                        openSettings()
                    } label: {
                        Glyph(.settings, size: 20)
                            .foregroundStyle(Palette.fg)
                            .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                            .glassEffect(Glass.bar.interactive(), in: .circle)
                            .frame(width: Metrics.Dictation.cardDiscMin, height: Metrics.tapTarget)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Voice settings")
                    .accessibilityIdentifier(AID.liveVoiceSettings)
                }

                Button {
                    Haptics.play(.light)
                    toggleMute()
                } label: {
                    ZStack {
                        Glyph(.mic, size: 20)
                        if isMuted {
                            // Crisp diagonal slash over the mic so muted reads at a glance without adding a new Glyph.Mark.
                            Path { path in
                                path.move(to: CGPoint(x: 2, y: 2))
                                path.addLine(to: CGPoint(x: 18, y: 18))
                            }
                            .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round))
                            .frame(width: Self.slashSize, height: Self.slashSize)
                        }
                    }
                    .foregroundStyle(isMuted ? Palette.on : Palette.fg)
                    .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                    .glassEffect(
                        isMuted ? Glass.regular.tint(Palette.fg).interactive() : Glass.bar.interactive(),
                        in: .circle
                    )
                    .frame(width: Metrics.Dictation.cardDiscMin, height: Metrics.tapTarget)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(isMuted ? "Unmute your microphone" : "Mute your microphone")
                .accessibilityIdentifier(AID.liveVoiceMute)

                Button {
                    Haptics.play(.light)
                    end()
                } label: {
                    Glyph(.close, size: 20)
                        .foregroundStyle(Palette.on)
                        .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                        .glassEffect(Glass.regular.tint(Palette.flag).interactive(), in: .circle)
                        .frame(width: Metrics.Dictation.cardDiscMin, height: Metrics.tapTarget)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("End the conversation")
                .accessibilityIdentifier(AID.liveVoiceEnd)
            }
            .padding(.leading, Metrics.Spacing.l)
            .padding(.trailing, Metrics.Spacing.s)
            .padding(.bottom, Metrics.Spacing.xs)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AID.liveVoiceBar)
    }
}

/// 24 vertical level bars that rest at 4 pt and animate only while someone speaks.
private struct LiveVoiceLevelBars: View {
    private static let barCount = 24
    private static let barWidth: CGFloat = 3.5
    private static let maxBarHeight: CGFloat = 26

    let speaker: LiveVoiceSession.Speaker
    let isMuted: Bool
    let level: Float
    let reduceMotion: Bool

    private var isSpeaking: Bool {
        speaker != .idle && !(isMuted && speaker == .you)
    }

    private var barColor: Color {
        switch speaker {
        case .idle: return Palette.muted
        case .you: return isMuted ? Palette.muted : Palette.fg
        case .ai: return Palette.ai
        }
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 0.08, paused: !isSpeaking || reduceMotion)) { timeline in
            let t = timeline.date.timeIntervalSinceReferenceDate * 6.25
            let amplitude = isSpeaking ? max(Double(level), 0.35) : 0
            HStack(spacing: Metrics.Spacing.xs) {
                ForEach(0..<Self.barCount, id: \.self) { index in
                    RoundedRectangle(cornerRadius: Self.barWidth / 2)
                        .fill(barColor)
                        .frame(width: Self.barWidth, height: barHeight(at: index, time: t, amplitude: amplitude))
                }
            }
            .frame(height: Self.maxBarHeight + 2, alignment: .center)
            .animation(Motion.standard, value: isSpeaking)
            .animation(Motion.standard, value: barColor)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: t)
        }
    }

    private func barHeight(at index: Int, time: Double, amplitude: Double) -> CGFloat {
        guard isSpeaking else { return 4 }
        if reduceMotion {
            let staticWave = 4 + 10 * amplitude * (0.4 + 0.6 * abs(sin(Double(index) * 0.7)))
            return CGFloat(staticWave)
        }
        let i = Double(index)
        let wave = abs(sin(time + i * 0.8) * cos(time * 0.6 + i * 0.33))
        return CGFloat(4 + wave * Double(Self.maxBarHeight - 4) * amplitude)
    }
}

#if DEBUG
    #Preview("Live voice bar, connecting") {
        ComposerGlass {
            LiveVoiceBar(
                speaker: .idle, speaking: .idle, words: "", restingWords: "Connecting", level: 0, isMuted: false,
                toggleMute: {}, end: {})
        }
        .padding()
        .background(Palette.bg)
    }

    #Preview("Live voice bar, listening") {
        ComposerGlass {
            LiveVoiceBar(speaker: .idle, speaking: .idle, words: "", level: 0, isMuted: false, toggleMute: {}, end: {})
        }
        .padding()
        .background(Palette.bg)
    }

    #Preview("Live voice bar, speaking") {
        ComposerGlass {
            LiveVoiceBar(
                speaker: .ai,
                speaking: .ai,
                words: "Yes, she did. She can do Tuesday or Thursday. Which one suits you?",
                level: 0.7, isMuted: false, toggleMute: {}, end: {})
        }
        .padding()
        .background(Palette.bg)
        .preferredColorScheme(.dark)
    }
#endif
