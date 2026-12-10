import AVFAudio
import Accessibility
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

struct DictationStream: View {
    let dictation: Dictation

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let pitch: CGFloat = 5
    private static let bar: CGFloat = 2.5
    private static let fade: CGFloat = 48

    var body: some View {
        TimelineView(.animation(paused: dictation.phase != .listening)) { context in
            Canvas { canvas, size in
                let levels = dictation.levels
                let step = Double(Dictation.sampleEvery.components.attoseconds) / 1e18
                let drift =
                    dictation.phase == .listening && !reduceMotion
                    ? min(context.date.timeIntervalSince(dictation.sampledAt) / step, 1) * Self.pitch : 0
                let count = Int(size.width / Self.pitch) + 1
                for slot in 0..<count {
                    let x = size.width - Self.bar - CGFloat(slot) * Self.pitch - drift
                    guard x > -Self.bar else { break }
                    let level = slot < levels.count ? levels[levels.count - 1 - slot] : nil
                    let height = 3 + 22 * CGFloat(level ?? 0)
                    let shade = (level == nil ? 0.30 : 0.95) * min(max(x / Self.fade, 0), 1)
                    let rect = CGRect(x: x, y: (size.height - height) / 2, width: Self.bar, height: height)
                    let bar = Path(roundedRect: rect, cornerRadius: Self.bar / 2)
                    canvas.fill(bar, with: .color(Palette.fg.opacity(shade)))
                }
            }
        }
        .frame(height: 26)
        .accessibilityHidden(true)
    }
}
