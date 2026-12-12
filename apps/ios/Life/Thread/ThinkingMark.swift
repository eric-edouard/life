import LifeUI
import SwiftUI
import UIKit

struct ThinkingMark: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var dot = Metrics.Thinking.dot

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: dot * Metrics.Thinking.spacingScale) {
                ForEach(0..<3, id: \.self) { i in
                    Circle().fill(Palette.muted).frame(width: dot, height: dot)
                        .opacity(reduceMotion ? 0.7 : 0.35 + 0.65 * max(0, sin(t * 4 - Double(i) * 0.9)))
                }
            }
        }
        .accessibilityHidden(true)
    }
}
