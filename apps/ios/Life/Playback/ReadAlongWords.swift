import LifeUI
import LifeWire
import SwiftUI
import Wire

/// A read-along's words, lit as they are heard (`litWord(at:)` on the player's heard position); a tap on one calls
/// `seek` with its time when there is audio. One text, so its lines break the same with or without timings and nothing
/// moves when they come or it plays. Its font and the lit and unlit colours are the caller's: a card's page colours, or
/// a bubble's ink.
struct ReadAlongWords: View {
    let source: ReadAlongSource
    let isCurrent: Bool
    var isDimmedBeforePlay = true
    var lit: Color = Palette.fg
    var unlit: Color = Palette.muted
    var rowSpacing: CGFloat = 0
    let seek: (Double) -> Void

    @Environment(PlaybackStore.self) private var playback

    /// The last word heard; nil before the first, or while it isn't playing.
    private var heard: Int? {
        isCurrent ? source.litWord(at: Int64((playback.heardPosition - source.start) * 1000)) : nil
    }

    var body: some View {
        TimedText(
            text: source.text, words: source.words, heard: heard, isWhole: !isCurrent && !isDimmedBeforePlay,
            isCurrent: isCurrent, isTappable: source.audio != nil, lit: lit, unlit: unlit
        )
        .equatable()
        .lineSpacing(rowSpacing)
        .environment(
            \.openURL,
            OpenURLAction { url in
                if let at = Int(url.lastPathComponent).flatMap(source.seekTime(ofWord:)) { seek(at) }
                return .handled
            }
        )
        .accessibilityElement(children: .ignore).accessibilityLabel(source.text)
    }
}

/// The words as one text, drawn again only when another word is heard, never on each tick of the player.
private struct TimedText: View, Equatable {
    let text: String
    let words: [[Int64]]?
    let heard: Int?
    /// Every word lit: read in silence.
    let isWhole: Bool
    let isCurrent: Bool
    let isTappable: Bool
    let lit: Color
    let unlit: Color

    var body: some View {
        Text(words.flatMap(timed) ?? plain).multilineTextAlignment(.leading)
            .contentTransition(.interpolate)
            .motion(Motion.standard, value: heard)
            .motion(Motion.standard, value: isWhole)
    }

    private var plain: AttributedString {
        var words = AttributedString(text)
        words.foregroundColor = isWhole || isCurrent ? lit : unlit
        return words
    }

    /// Each word its own link, so a tap finds it wherever the text wraps.
    private func timed(_ words: [[Int64]]) -> AttributedString? {
        guard let ranges = words.ranges(in: text), !ranges.isEmpty else { return nil }
        var all = AttributedString(text)
        all.foregroundColor = isWhole ? lit : unlit
        for (index, range) in ranges.enumerated() {
            guard let range = Range(range, in: text),
                let start = AttributedString.Index(range.lowerBound, within: all),
                let end = AttributedString.Index(range.upperBound, within: all)
            else { continue }
            if isTappable { all[start..<end].link = URL(string: "word:/\(index)") }
            all[start..<end].foregroundColor = isWhole || heard.map { index <= $0 } ?? false ? lit : unlit
        }
        return all
    }
}
