import CoreGraphics
import Foundation
import SwiftUI

/// Lucide's minimalist 6-tooth rounded settings gear (`lucide-static 1.89.0`) on a 24x24 grid.
public struct SettingsGearShape: Shape, Sendable {
    public init() {}

    public nonisolated func path(in rect: CGRect) -> Path {
        let radius: CGFloat = 2.34
        // Exact arc vertices from Lucide's 6-tooth settings path.
        let vertices: [(point: CGPoint, sweep: Bool)] = [
            (CGPoint(x: 14.330, y: 4.136), true),
            (CGPoint(x: 17.649, y: 6.051), false),
            (CGPoint(x: 19.979, y: 10.084), true),
            (CGPoint(x: 19.979, y: 13.915), false),
            (CGPoint(x: 17.649, y: 17.948), true),
            (CGPoint(x: 14.330, y: 19.863), false),
            (CGPoint(x: 9.671, y: 19.863), true),
            (CGPoint(x: 6.351, y: 17.948), false),
            (CGPoint(x: 4.021, y: 13.915), true),
            (CGPoint(x: 4.021, y: 10.084), false),
            (CGPoint(x: 6.350, y: 6.051), true),
            (CGPoint(x: 9.671, y: 4.136), false),
        ]

        var path = Path()
        var current = CGPoint(x: 9.671, y: 4.136)
        path.move(to: current)
        for vertex in vertices {
            Self.addCircularArc(to: &path, from: current, to: vertex.point, radius: radius, sweep: vertex.sweep)
            current = vertex.point
        }
        path.closeSubpath()

        // Inner circle centered at (12, 12) with radius 3.
        path.addEllipse(in: CGRect(x: 9, y: 9, width: 6, height: 6))

        let scale = CGAffineTransform(scaleX: rect.width / 24, y: rect.height / 24)
        let translate = CGAffineTransform(translationX: rect.minX, y: rect.minY)
        return path.applying(scale).applying(translate)
    }

    private nonisolated static func addCircularArc(
        to path: inout Path,
        from start: CGPoint,
        to end: CGPoint,
        radius: CGFloat,
        sweep: Bool
    ) {
        let dx = end.x - start.x
        let dy = end.y - start.y
        let dist = hypot(dx, dy)
        guard dist > 0.0001 else { return }

        let half = dist / 2
        let r = max(radius, half)
        let h = sqrt(max(0, r * r - half * half))
        let midX = (start.x + end.x) / 2
        let midY = (start.y + end.y) / 2
        let nx = -dy / dist
        let ny = dx / dist
        let sign: CGFloat = sweep ? 1 : -1
        let center = CGPoint(x: midX + sign * h * nx, y: midY + sign * h * ny)

        let startAngle = Angle(radians: Double(atan2(start.y - center.y, start.x - center.x)))
        let endAngle = Angle(radians: Double(atan2(end.y - center.y, end.x - center.x)))
        path.addArc(center: center, radius: r, startAngle: startAngle, endAngle: endAngle, clockwise: !sweep)
    }
}

/// Cross-platform SwiftUI view drawing Lucide's 6-tooth settings gear stroked in the foreground style.
public struct SettingsGearIcon: View {
    public var size: CGFloat
    public var weight: CGFloat

    public init(size: CGFloat = 18, weight: CGFloat = 1.8) {
        self.size = size
        self.weight = weight
    }

    public var body: some View {
        SettingsGearShape()
            .stroke(style: StrokeStyle(lineWidth: weight * size / 24, lineCap: .round, lineJoin: .round))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}
