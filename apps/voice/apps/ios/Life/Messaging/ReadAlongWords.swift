import LifeWire
import LifeUI
import SwiftUI
import Wire

struct ReadAlongWords: View {
    let source: ReadAlongSource
    let isCurrent: Bool
    var lit: AnyShapeStyle = AnyShapeStyle(Palette.fg)
    var unlit: AnyShapeStyle = AnyShapeStyle(Palette.muted)
    let seek: (Double) -> Void

    @Environment(PlaybackStore.self) private var playback

    var body: some View {
        let text = source.text
        if let ranges = source.words?.ranges(in: text), !ranges.isEmpty {
            let spoken = source.litWord(at: Int64((playback.heardPosition - source.start) * 1000))
            // Dim until played, then lit as each word is said (voice is read, not drawn).
            let isLit = { (index: Int) in isCurrent && (spoken.map { index <= $0 } ?? false) }
            FlowLayout {
                ForEach(Array(ranges.enumerated()), id: \.offset) { index, range in
                    Text((text as NSString).substring(with: range) + (index < ranges.count - 1 ? " " : ""))
                        .lineLimit(1)
                        .foregroundStyle(isLit(index) ? lit : unlit)
                        .motion(Motion.standard, value: isLit(index))
                        .contentShape(.rect)
                        .onTapGesture {
                            if source.audio != nil, let at = source.seekTime(ofWord: index) { seek(at) }
                        }
                }
            }
            .accessibilityElement(children: .ignore).accessibilityLabel(text)
        } else {
            // No timings: dim until played, then whole.
            // At its words' width, so a short note's bubble hugs it.
            Text(text).foregroundStyle(isCurrent ? lit : unlit).multilineTextAlignment(.leading)
        }
    }
}
