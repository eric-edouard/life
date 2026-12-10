import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct ThinkingMark: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric private var dot = 4.0

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: dot * 0.8) {
                ForEach(0..<3, id: \.self) { i in
                    Circle().fill(Palette.muted).frame(width: dot, height: dot)
                        .opacity(reduceMotion ? 0.7 : 0.35 + 0.65 * max(0, sin(t * 4 - Double(i) * 0.9)))
                }
            }
        }
        .accessibilityHidden(true)
    }
}
