import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import SwiftUI

struct DictationStream: View {
    let dictation: Dictation

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    private static let pitch: CGFloat = 5
    private static let bar: CGFloat = 2.5
    private static let fade: CGFloat = 48

    var body: some View {
        TimelineView(
            .animation(minimumInterval: 1.0 / 60, paused: dictation.phase != .listening || scenePhase != .active)
        ) { context in
            Canvas { canvas, size in
                guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0 else { return }
                let count = Dictation.streamBarCount(forWidth: Double(size.width), pitch: Double(Self.pitch))
                guard count > 0 else { return }
                let levels = dictation.levels
                let drift: CGFloat =
                    dictation.phase == .listening && !reduceMotion
                    ? CGFloat(
                        Dictation.streamDrift(
                            elapsed: context.date.timeIntervalSince(dictation.sampledAt),
                            pitch: Double(Self.pitch)
                        )
                    ) : 0
                let fadeWidth = min(Self.fade, max(1, (size.width - Self.bar) / 2))
                // Resolve dynamic `Palette.fg` once per frame so per-bar fills never hit UIKit trait resolution.
                let ink = canvas.resolve(.color(Palette.fg))
                for slot in 0..<count {
                    let x = size.width - Self.bar - CGFloat(slot) * Self.pitch - drift
                    guard x > -Self.bar else { break }
                    let level = slot < levels.count ? levels[levels.count - 1 - slot] : nil
                    let height = 3 + 22 * CGFloat(level ?? 0)
                    let rect = CGRect(x: x, y: (size.height - height) / 2, width: Self.bar, height: height)
                    let edge = min(rect.minX, size.width - rect.maxX)
                    let shade = (level == nil ? 0.30 : 0.95) * min(max(edge / fadeWidth, 0), 1)
                    guard shade > 0 else { continue }
                    let bar = Path(roundedRect: rect, cornerRadius: Self.bar / 2)
                    canvas.opacity = shade
                    canvas.fill(bar, with: ink)
                }
            }
        }
        .frame(height: Metrics.waveform)
        .accessibilityHidden(true)
    }
}
