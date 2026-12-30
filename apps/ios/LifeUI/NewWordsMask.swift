import QuartzCore
import UIKit

/// The new words of a live answer coming in from left to right, with the ink of heard words (`RevealInk`). The words are
/// laid out and drawn once, whole: only a mask over them moves, by itself, so a fade costs no layout and no frame of ours.
@MainActor struct NewWordsMask {
    private struct Fresh {
        let range: NSRange
        let begins: CFTimeInterval
        let sweep: CFTimeInterval
        var ends: CFTimeInterval { begins + sweep }
    }

    /// More at once is no writing: an answer that came whole, or one he comes back to.
    static let most = 300

    private var fresh: [Fresh] = []
    /// When its last words are fully in; nil once nothing moves.
    var ends: CFTimeInterval? { fresh.last.map { $0.ends + RevealInk.fade } }

    /// Notes the words past `before`, which start once those before them are in, never more than a sweep behind.
    mutating func grew(from before: Int, to length: Int, at now: CFTimeInterval) {
        // Written over (a link's address folding away): what stood past there is no more.
        if length < before { fresh.removeAll { NSMaxRange($0.range) > length } }
        guard length > before, length - before <= Self.most else { return }
        let begins = max(now, fresh.last?.ends ?? now)
        let ends = min(begins + Double(length - before) * RevealInk.glyphDelay, now + RevealInk.sweep)
        fresh.append(
            Fresh(range: NSRange(location: before, length: length - before), begins: begins, sweep: ends - begins))
    }

    /// Notes words that landed at once, however many: in within one sweep.
    mutating func landed(_ range: NSRange, at now: CFTimeInterval) {
        guard range.length > 0 else { return }
        let sweep = min(Double(range.length) * RevealInk.glyphDelay, RevealInk.sweep)
        fresh = [Fresh(range: range, begins: now, sweep: sweep)]
    }

    /// The mask over `view` as its words now stand, their layout already made; nil once all are in.
    mutating func layer(for view: UITextView, at now: CFTimeInterval) -> CALayer? {
        guard let manager = view.textLayoutManager, let content = manager.textContentManager
        else { return nil }
        let inset = view.textContainerInset
        let scale = max(view.traitCollection.displayScale, 1)
        let area = view.isScrollEnabled ? view.bounds.union(CGRect(origin: .zero, size: view.contentSize)) : view.bounds
        return layer(in: area, at: now) { words in
            guard let from = content.location(content.documentRange.location, offsetBy: words.range.location),
                let to = content.location(from, offsetBy: words.range.length),
                let range = NSTextRange(location: from, end: to)
            else { return [] }
            var lines: [CGRect] = []
            manager.enumerateTextSegments(in: range, type: .standard, options: .rangeNotRequired) { _, frame, _, _ in
                // On whole pixels, so words side by side leave no seam.
                let frame = frame.offsetBy(dx: inset.left, dy: inset.top)
                let edges = [frame.minX, frame.minY, frame.maxX, frame.maxY].map { ($0 * scale).rounded() / scale }
                let line = CGRect(x: edges[0], y: edges[1], width: edges[2] - edges[0], height: edges[3] - edges[1])
                // TextKit names the text's last line twice, and a hole cut twice in the steady words is filled again.
                if line.width > 0, line.height > 0, line != lines.last { lines.append(line) }
                return true
            }
            return lines
        }
    }

    mutating func layer(for field: UITextField, at now: CFTimeInterval) -> CALayer? {
        layer(in: field.bounds, at: now) { words in
            guard let from = field.position(from: field.beginningOfDocument, offset: words.range.location),
                let to = field.position(from: from, offset: words.range.length),
                let range = field.textRange(from: from, to: to)
            else { return [] }
            return field.selectionRects(for: range).map(\.rect).filter { !$0.isEmpty }
        }
    }

    private mutating func layer(in area: CGRect, at now: CFTimeInterval, segments: (Fresh) -> [CGRect]) -> CALayer? {
        fresh.removeAll { $0.ends + RevealInk.fade <= now }
        guard !fresh.isEmpty else { return nil }
        let whole = area.insetBy(dx: -RevealInk.overhang, dy: -RevealInk.overhang)
        let mask = CALayer()
        (mask.frame, mask.bounds.origin) = (whole, whole.origin)
        let steady = CAShapeLayer()
        (steady.frame, steady.bounds.origin, steady.fillRule) = (whole, whole.origin, .evenOdd)
        let path = CGMutablePath()
        path.addRect(whole)
        for words in fresh {
            let lines = segments(words)
            let width = lines.reduce(0) { $0 + $1.width }
            var passed: CGFloat = 0
            for line in lines {
                path.addRect(line)
                mask.addSublayer(
                    Self.ink(
                        over: line, from: words.begins + words.sweep * passed / width,
                        lasting: words.sweep * line.width / width))
                passed += line.width
            }
        }
        steady.path = path
        mask.addSublayer(steady)
        return mask
    }

    /// One line's new words, clear until `begins`: a soft edge crosses them, each glyph taking `RevealInk.fade`.
    private static func ink(over line: CGRect, from begins: CFTimeInterval, lasting sweep: CFTimeInterval) -> CALayer {
        let ink = CAGradientLayer()
        ink.frame = line
        ink.colors = [UIColor.black.cgColor, UIColor.clear.cgColor]
        (ink.startPoint, ink.endPoint) = (CGPoint(x: 0, y: 0.5), CGPoint(x: 1, y: 0.5))
        // The edge is as wide as the sweep goes in one fade, in shares of the line.
        let edge = RevealInk.fade / max(sweep, RevealInk.fade / 4)
        let move = CABasicAnimation(keyPath: #keyPath(CAGradientLayer.locations))
        (move.fromValue, move.toValue) = ([-edge, 0], [1, 1 + edge])
        (move.beginTime, move.duration, move.fillMode) = (begins, sweep + RevealInk.fade, .backwards)
        ink.locations = [1, NSNumber(value: 1 + edge)]
        ink.add(move, forKey: "ink")
        return ink
    }
}
