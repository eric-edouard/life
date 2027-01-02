import SwiftUI

/// The prototype's own marks (`docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html`), drawn from its SVG paths on a 24 grid:
/// the one place they live. A mark is stroked in the surrounding foreground style, `weight` as the prototype strokes it.

/// An icon Life names by key (`LifeIcons`, Lucide's drawings): stroked like a `Glyph`, 2 on its 24 grid, round caps
/// and joins, in the surrounding foreground style. Nothing for a key this build lacks (Life may add keys): `LifeIcon.has`.

extension Glyph {
    /// The mark as an image, for a system menu's row or inside a line of text (which draw only images): tinted like the
    /// text around it. `crop` keeps only the middle of its box (a mark drawn small inside its 24 grid, like `.open`), so a
    /// line of text keeps its height.
    @MainActor public static func image(_ mark: Mark, size: CGFloat = 22, crop: CGFloat? = nil) -> Image {
        Image(uiImage: uiImage(mark, size: size, crop: crop))
    }

    @preconcurrency
    @MainActor public static func uiImage(_ mark: Mark, size: CGFloat = 22, crop: CGFloat? = nil) -> UIImage {
        let key = ImageKey(mark: mark, size: size, crop: crop)
        if let drawn = images[key] { return drawn }
        let renderer = ImageRenderer(
            content: Glyph(mark, size: size).frame(width: crop ?? size, height: crop ?? size).foregroundStyle(.black))
        renderer.scale = 3
        guard let image = renderer.uiImage else { return UIImage() }
        let drawn = image.withRenderingMode(.alwaysTemplate)
        images[key] = drawn
        return drawn
    }

    /// Each mark drawn once per size: a menu's body runs on every keystroke of the field it sits in.
    @MainActor private static var images: [ImageKey: UIImage] = [:]
    private struct ImageKey: Hashable {
        let mark: Mark, size: CGFloat, crop: CGFloat?
    }
}

/// An SVG path's `d` on a 24 grid, scaled to the rect it is drawn in: M, L, H, V, C, Q, A and Z, absolute and relative.
nonisolated struct SVGPath: Shape {
    let d: String
    init(_ d: String) { self.d = d }

    func path(in rect: CGRect) -> Path {
        var path = Path()
        var tokens = Self.tokens(d)[...]
        var (point, start) = (CGPoint.zero, CGPoint.zero)
        var command: Character = "M"
        func number() -> CGFloat { CGFloat(Double(tokens.popFirst() ?? "0") ?? 0) }
        while let next = tokens.first {
            if let letter = next.first, letter.isLetter {
                command = letter
                tokens.removeFirst()
                if "zZ".contains(letter) {
                    path.closeSubpath()
                    point = start
                    continue
                }
            }
            let isRelative = command.isLowercase
            let base = isRelative ? point : .zero
            switch command.lowercased() {
            case "m":
                point = CGPoint(x: base.x + number(), y: base.y + number())
                start = point
                path.move(to: point)
                command = isRelative ? "l" : "L"
            case "l":
                point = CGPoint(x: base.x + number(), y: base.y + number())
                path.addLine(to: point)
            case "h":
                point.x = base.x + number()
                path.addLine(to: point)
            case "v":
                point.y = base.y + number()
                path.addLine(to: point)
            case "c":
                let a = CGPoint(x: base.x + number(), y: base.y + number())
                let b = CGPoint(x: base.x + number(), y: base.y + number())
                point = CGPoint(x: base.x + number(), y: base.y + number())
                path.addCurve(to: point, control1: a, control2: b)
            case "q":
                let a = CGPoint(x: base.x + number(), y: base.y + number())
                point = CGPoint(x: base.x + number(), y: base.y + number())
                path.addQuadCurve(to: point, control: a)
            case "a":
                let (rx, ry, turn) = (number(), number(), number())
                let (large, sweep) = (number() != 0, number() != 0)
                let end = CGPoint(x: base.x + number(), y: base.y + number())
                Self.arc(&path, from: point, to: end, radii: (rx, ry), turn: turn, large: large, sweep: sweep)
                point = end
            default: return path
            }
        }
        return path.applying(CGAffineTransform(scaleX: rect.width / 24, y: rect.height / 24))
            .applying(CGAffineTransform(translationX: rect.minX, y: rect.minY))
    }

    /// "m6 14" and "0 0 0-3 3" split into commands and numbers.
    private static func tokens(_ d: String) -> [String] {
        var out: [String] = []
        var number = ""
        func flush() {
            if !number.isEmpty { out.append(number) }
            number = ""
        }
        for c in d {
            if c.isLetter {
                flush()
                out.append(String(c))
            } else if c == "-" {
                flush()
                number = "-"
            } else if c == " " || c == "," {
                flush()
            } else if c == ".", number.contains(".") {
                flush()
                number = "."
            } else {
                number.append(c)
            }
        }
        flush()
        return out
    }

    /// An SVG arc (endpoint form) as cubic curves of at most a quarter turn each (SVG implementation notes, F.6.5).
    private static func arc(
        _ path: inout Path, from p: CGPoint, to q: CGPoint, radii: (CGFloat, CGFloat), turn: CGFloat, large: Bool,
        sweep: Bool
    ) {
        guard p != q, radii.0 != 0, radii.1 != 0 else { path.addLine(to: q); return }
        var (rx, ry) = (abs(radii.0), abs(radii.1))
        let phi = turn * .pi / 180
        let (cosP, sinP) = (cos(phi), sin(phi))
        let (dx, dy) = ((p.x - q.x) / 2, (p.y - q.y) / 2)
        let (x1, y1) = (cosP * dx + sinP * dy, -sinP * dx + cosP * dy)
        let grow = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry)
        if grow > 1 { (rx, ry) = (rx * grow.squareRoot(), ry * grow.squareRoot()) }
        let top = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let scale = (large == sweep ? -1 : 1) * max(0, top / (rx * rx * y1 * y1 + ry * ry * x1 * x1)).squareRoot()
        let (cx1, cy1) = (scale * rx * y1 / ry, -scale * ry * x1 / rx)
        let (cx, cy) = (cosP * cx1 - sinP * cy1 + (p.x + q.x) / 2, sinP * cx1 + cosP * cy1 + (p.y + q.y) / 2)
        let start = atan2((y1 - cy1) / ry, (x1 - cx1) / rx)
        var sweepBy = atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - start
        if sweep, sweepBy < 0 { sweepBy += 2 * .pi } else if !sweep, sweepBy > 0 { sweepBy -= 2 * .pi }
        let pieces = Int((abs(sweepBy) / (.pi / 2)).rounded(.up))
        let step = sweepBy / CGFloat(pieces)
        let k = 4 / 3 * tan(step / 4)
        func at(_ a: CGFloat) -> (CGPoint, CGPoint) {
            let (c, s) = (cos(a), sin(a))
            let point = CGPoint(x: cx + rx * c * cosP - ry * s * sinP, y: cy + rx * c * sinP + ry * s * cosP)
            let slope = CGPoint(x: -rx * s * cosP - ry * c * sinP, y: -rx * s * sinP + ry * c * cosP)
            return (point, slope)
        }
        for i in 0..<pieces {
            let (a, b) = (start + step * CGFloat(i), start + step * CGFloat(i + 1))
            let ((p0, d0), (p1, d1)) = (at(a), at(b))
            path.addCurve(
                to: p1, control1: CGPoint(x: p0.x + k * d0.x, y: p0.y + k * d0.y),
                control2: CGPoint(x: p1.x - k * d1.x, y: p1.y - k * d1.y))
        }
    }
}
