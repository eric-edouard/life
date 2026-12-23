import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A group's faces, overlapping by a quarter, at most `Metrics.Chat.facesShown`, then "+N" for the rest. Each is cut
/// where the next sits, so they part on any page with no ring drawn, and every initial stays whole.
struct StackedFaces: View {
    let faces: [ChatFace]
    var size: CGFloat = Metrics.Chat.stackedFace
    /// Members past the faces Life sent (a group's `more`), counted in "+N".
    var more = 0

    var body: some View {
        let shown = faces.prefix(Metrics.Chat.facesShown)
        let rest = faces.count - shown.count + more
        let step = size * 0.76
        HStack(spacing: step - size) {
            ForEach(Array(shown.enumerated()), id: \.offset) { i, face in
                face.drawn(size: size)
                    .cutUnder(
                        i < shown.count - 1 ? faces[i + 1].kind : nil, size: size,
                        at: i < shown.count - 1 || rest > 0 ? CGSize(width: step, height: 0) : nil)
            }
            if rest > 0 {
                Text("+\(rest)").font(.metaStrong).monospacedDigit().foregroundStyle(Palette.muted)
                    .lineLimit(1).minimumScaleFactor(0.6)
                    .frame(width: size, height: size).background(Palette.tint, in: .circle)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.label(names: shown.map(\.name), rest: rest))
    }

    static func label(names: [String], rest: Int) -> String {
        let named = names.formatted(.list(type: .and))
        return rest > 0 ? "\(named) and \(rest) more" : named
    }
}
