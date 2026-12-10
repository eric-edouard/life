import AVFAudio
import Accessibility
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

struct LiveWordsText: View {
    var head = ""
    let words: [LiveWord]
    var tail = ""

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            text
        } else {
            // Frames only while a glyph is still fading; the last one draws every word whole.
            TimelineView(FramesUntil(end: LiveWords.settledAt(words))) { context in
                text.textRenderer(WordFade(words: words, now: context.date))
            }
        }
    }

    private var text: Text {
        let spoken = words.indices.reduce(Text(verbatim: head)) { line, i in
            let word = Text(verbatim: (i == 0 ? "" : " ") + words[i].text).customAttribute(SpokenWord(index: i))
            return Text("\(line)\(word)")
        }
        return Text("\(spoken)\(Text(verbatim: tail))")
    }
}
