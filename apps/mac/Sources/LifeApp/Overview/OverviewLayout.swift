import Foundation
import LifeAppWire

/// Where everything sits: one pure answer for the rows, the ports the lines leave from and the lines themselves.
struct OverviewLayout {
    static let row: CGFloat = 29
    static let gap: CGFloat = 15
    static let column: CGFloat = 236
    static let lifeColumn: CGFloat = 196
    static let hub: CGFloat = 76

    let size: CGSize
    let left: [String: CGFloat]
    let right: [String: CGFloat]

    init(state: OverviewState, size: CGSize) {
        self.size = size
        left = Self.places(state.sources, height: size.height, row: Self.row, gap: Self.gap)
        right = Self.places(state.life, height: size.height, row: Self.row * 1.7, gap: Self.gap * 1.6)
    }

    private static func places(
        _ nodes: [OverviewState.Node], height: CGFloat, row: CGFloat, gap: CGFloat
    ) -> [String: CGFloat] {
        var y: CGFloat = 0
        var group: Int?
        var out: [String: CGFloat] = [:]
        for node in nodes {
            if let group, group != node.group { y += gap }
            group = node.group
            out[node.id] = y + row / 2
            y += row
        }
        let top = max(0, (height - y) / 2)
        return out.mapValues { $0 + top }
    }

    var centre: CGPoint { CGPoint(x: size.width / 2, y: size.height / 2) }

    /// The port a node's line leaves from.
    func port(_ id: String) -> CGPoint? {
        if let y = left[id] { return CGPoint(x: Self.column, y: y) }
        if let y = right[id] { return CGPoint(x: size.width - Self.lifeColumn, y: y) }
        return nil
    }
}
