import Glance
import SwiftUI

/// A live transcript's words as last heard: Kit's `WordReveal` (which words are new) and when they arrived. Everywhere
/// live words grow (the composer's dictation preview, a "Hey Life" bubble) draws them the same way: the steady words
/// as they are, the newly heard ones fading in from left to right (`HeardWordsText`).
public struct HeardWords {
    public static let revealDuration: TimeInterval = RevealInk.duration
    public let reveal: WordReveal
    public let start = Date.now

    public init(previous: Self?, current: String) {
        reveal = WordReveal(previous: previous?.reveal, current: current)
    }

    /// The words after `prefix`, the newly heard ones marked for the ink. Lays out once; only the ink changes.
    public func text(after prefix: Text = Text(verbatim: "")) -> Text {
        let fresh = Text(verbatim: reveal.fresh).customAttribute(NewSpeech())
        return Text("\(prefix)\(Text(verbatim: reveal.steady))\(fresh)")
    }
}

/// `HeardWords` drawn: the new words sweep in left to right, glyph by glyph; still under Reduce Motion or when
/// `isAnimated` is off.
public struct HeardWordsText: View {
    let heard: HeardWords
    let prefix: Text
    let isAnimated: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(_ heard: HeardWords, after prefix: Text = Text(verbatim: ""), isAnimated: Bool = true) {
        (self.heard, self.prefix, self.isAnimated) = (heard, prefix, isAnimated)
    }

    public var body: some View {
        let text = heard.text(after: prefix)
        if reduceMotion || !isAnimated || !heard.reveal.hasNewWords {
            text.transition(.identity)
        } else {
            RevealedText(text: text, start: heard.start)
                .id(heard.start)
                .transition(.identity)
        }
    }
}

/// `text`'s new words sweeping in from `start`: the one drawing of the ink.
private struct RevealedText: View {
    let text: Text
    let start: Date

    var body: some View {
        TimelineView(RevealFrames(start: start)) { frame in
            text.textRenderer(RevealInk(elapsed: frame.date.timeIntervalSince(start)))
        }
    }
}

/// Words that all come at once (a draft that just landed), drawn with the same ink: laid out whole, then swept in left
/// to right from `start`; still with no `start`, and under Reduce Motion.
public struct SweptText: View {
    let text: Text
    let start: Date?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(_ text: Text, from start: Date?) { (self.text, self.start) = (text, start) }

    public var body: some View {
        if let start, !reduceMotion {
            RevealedText(text: text.customAttribute(NewSpeech()), start: start)
        } else {
            text
        }
    }
}

/// Live words that grow in place (a "Hey Life" bubble): it keeps its own `HeardWords`, so only newly heard words fade
/// in and corrected ones change where they stand.
public struct LiveWords: View {
    let words: String
    @State private var heard: HeardWords?

    public init(_ words: String) { self.words = words }

    public var body: some View {
        Group {
            if let heard { HeardWordsText(heard) } else { Text(verbatim: words) }
        }
        .contentTransition(.identity)
        .onChange(of: words, initial: true) { _, current in
            guard !current.isEmpty else { return }
            heard = HeardWords(previous: heard, current: current)
        }
    }
}

extension View {
    /// What stands under words being written: out of sight while they come in, then in from left to right like them. Its
    /// room is kept, so nothing moves. `words` grows with them; 0 before the first.
    public func comesAfter(words: Int) -> some View { modifier(AfterWords(words: words)) }
}

private struct AfterWords: ViewModifier {
    let words: Int
    @State private var isIn = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The soft edge crossing it, in shares of its width.
    private static let edge = 0.3

    func body(content: Content) -> some View {
        let isShown = isIn || words == 0 || reduceMotion
        content
            .mask {
                LinearGradient(
                    colors: [.black, .clear], startPoint: UnitPoint(x: isShown ? 1 : -Self.edge, y: 0.5),
                    endPoint: UnitPoint(x: isShown ? 1 + Self.edge : 0, y: 0.5))
            }
            .onChange(of: words, initial: true) { if words > 0, !reduceMotion { isIn = false } }
            .task(id: words) {
                guard words > 0, !reduceMotion else { return }
                do { try await Task.sleep(for: .seconds(RevealInk.duration)) } catch { return }
                Motion.animate(.linear(duration: RevealInk.duration)) { isIn = true }
            }
    }
}

private struct NewSpeech: TextAttribute {}

/// The ink of new words, heard or drafted: each glyph fades in over `fade`, one after another across at most `sweep`.
struct RevealInk: TextRenderer {
    static let fade: TimeInterval = 0.125
    static let sweep: TimeInterval = 0.5
    static let glyphDelay: TimeInterval = 0.015625
    /// Room for what a glyph draws outside its line.
    static let overhang: CGFloat = 8
    /// From the first new glyph starting to the last one fully in.
    static let duration: TimeInterval = sweep + fade
    let elapsed: TimeInterval

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        var count = 0
        for line in layout {
            for run in line where run[NewSpeech.self] != nil {
                count += run.count
            }
        }
        let delay = min(Self.glyphDelay, Self.sweep / Double(max(1, count - 1)))
        var glyph = 0
        for line in layout {
            for run in line {
                guard run[NewSpeech.self] != nil else {
                    context.draw(run)
                    continue
                }
                for slice in run {
                    var ink = context
                    ink.opacity *= min(1, max(0, (elapsed - Double(glyph) * delay) / Self.fade))
                    ink.draw(slice)
                    glyph += 1
                }
            }
        }
    }
}

/// Stop requesting frames once even the end of a long phrase has appeared.
private struct RevealFrames: TimelineSchedule {
    private static let interval: TimeInterval = 1.0 / 120
    let start: Date

    func entries(from date: Date, mode _: TimelineScheduleMode) -> AnyIterator<Date> {
        let end = start.addingTimeInterval(RevealInk.duration)
        var next: Date? = date
        return AnyIterator {
            guard let frame = next else { return nil }
            next = frame < end ? min(frame.addingTimeInterval(Self.interval), end) : nil
            return frame
        }
    }
}
