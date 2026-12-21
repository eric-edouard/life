import LifeWire
import LifeUI
import SwiftUI
import Wire

struct ReadAlongWords: View {
    let source: ReadAlongSource
    let isCurrent: Bool
    var isDimmedBeforePlay = true
    var lit: AnyShapeStyle = AnyShapeStyle(Palette.fg)
    var unlit: AnyShapeStyle = AnyShapeStyle(Palette.muted)
    var rowSpacing: CGFloat = 0
    let seek: (Double) -> Void

    @Environment(PlaybackStore.self) private var playback

    var body: some View {
        let text = source.text
        if let ranges = source.words?.ranges(in: text), !ranges.isEmpty {
            let spoken = source.litWord(at: Int64((playback.heardPosition - source.start) * 1000))
            // Voice cards stay full brightness until playback starts so the owner can read silently (SHARED-RULES §10);
            // once playing, words said so far stay lit and upcoming words dim.
            let isLit = { (index: Int) in
                isCurrent ? (spoken.map { index <= $0 } ?? false) : !isDimmedBeforePlay
            }
            FlowLayout(rowSpacing: rowSpacing) {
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
            // No timings: full brightness on silent-readable surfaces, else dim until played.
            // At its words' width, so a short note's bubble hugs it.
            Text(text).foregroundStyle(isCurrent || !isDimmedBeforePlay ? lit : unlit).multilineTextAlignment(.leading)
        }
    }
}
