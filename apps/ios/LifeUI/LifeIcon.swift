import SwiftUI

public struct LifeIcon: View {
    let key: String
    let size: CGFloat

    public init(_ key: String, size: CGFloat = 18) { (self.key, self.size) = (key, size) }

    /// Whether this build draws `key`.
    public static func has(_ key: String) -> Bool { LifeIcons.paths[key] != nil }

    public var body: some View {
        ZStack {
            ForEach(Array((LifeIcons.paths[key] ?? []).enumerated()), id: \.offset) { _, d in
                SVGPath(d).stroke(style: StrokeStyle(lineWidth: 2 * size / 24, lineCap: .round, lineJoin: .round))
            }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}
