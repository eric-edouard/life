import CoreGraphics
import SwiftUI

/// The way of the sun over the day: setup's progress on top of each page, and the day itself at the end. One curve, so
/// the sun on it is always where its moment is marked.
nonisolated public struct DayArc: Shape {
    public static let box = CGSize(width: 353, height: 84)
    private static let points = [
        CGPoint(x: 8, y: 72), CGPoint(x: 90, y: -18), CGPoint(x: 263, y: -18), CGPoint(x: 345, y: 72),
    ]

    public init() {}

    /// Where the sun stands at `part` of the day, from 0 to 1, in a space of `size`.
    public static func point(at part: Double, in size: CGSize) -> CGPoint {
        let part = min(max(part, 0), 1)
        let rest = 1 - part
        let weights = [
            rest * rest * rest, 3 * rest * rest * part, 3 * rest * part * part, part * part * part,
        ]
        let x = zip(weights, points).reduce(0) { $0 + $1.0 * $1.1.x }
        let y = zip(weights, points).reduce(0) { $0 + $1.0 * $1.1.y }
        return CGPoint(x: x * size.width / box.width, y: y * size.height / box.height)
    }

    /// The middle of one of `count` equal parts of the day.
    public static func part(_ index: Int, of count: Int) -> Double {
        count > 0 ? (Double(index) + 0.5) / Double(count) : 0
    }

    /// The part `x` is nearest to, for a finger on the arc.
    public static func index(at x: CGFloat, width: CGFloat, of count: Int) -> Int {
        let size = CGSize(width: width, height: box.height)
        return (0..<count).min {
            abs(point(at: part($0, of: count), in: size).x - x) < abs(point(at: part($1, of: count), in: size).x - x)
        } ?? 0
    }

    public func path(in rect: CGRect) -> Path {
        func at(_ index: Int) -> CGPoint {
            CGPoint(
                x: rect.minX + Self.points[index].x * rect.width / Self.box.width,
                y: rect.minY + Self.points[index].y * rect.height / Self.box.height)
        }
        return Path { path in
            path.move(to: at(0))
            path.addCurve(to: at(3), control1: at(1), control2: at(2))
        }
    }
}
