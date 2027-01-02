import SwiftUI

/// An icon Life names by key (`LifeIcons`, Lucide's drawings): stroked like a `Glyph`, 2 on its 24 grid, round caps
/// and joins, in the surrounding foreground style. Nothing for a key this build lacks (Life may add keys): `LifeIcon.has`.
public struct LifeIcon: View {
    let paths: [String]
    let size: CGFloat

    public init(_ key: String, size: CGFloat = 18) {
        self.paths = LifeIcons.paths[key] ?? []
        self.size = size
    }

    /// Renders server-resolved 24x24 SVG path strings directly (e.g. plugin icons).
    public init(paths: [String], size: CGFloat = 18) {
        self.paths = paths
        self.size = size
    }

    /// Whether this build draws `key`.
    public static func has(_ key: String) -> Bool { LifeIcons.paths[key] != nil }

    public var body: some View {
        ZStack {
            ForEach(Array(paths.enumerated()), id: \.offset) { _, d in
                SVGPath(d).stroke(style: StrokeStyle(lineWidth: 2 * size / 24, lineCap: .round, lineJoin: .round))
            }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}
