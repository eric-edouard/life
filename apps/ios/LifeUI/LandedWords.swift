import SwiftUI
import UIKit

/// Words a dictation just put in a field: the field's whole text with them, and where they stand in it.
public struct LandedWords: Equatable, Sendable {
    let id = UUID()
    let text: String
    let range: NSRange

    /// `words` ending at `end` in `text`.
    public init(_ words: String, endingAt end: String.Index, in text: String) {
        let through = NSRange(text.startIndex..<end, in: text).length
        let length = min(through, words.utf16.count)
        (self.text, range) = (text, NSRange(location: through - length, length: length))
    }
}

extension View {
    /// On a text field of `text` that takes dictated words: the ones that land fade in where they stand, every other word is
    /// left alone, and the field scrolls to their end. `lines` is the most the field shows.
    public func shows(landed: LandedWords?, in text: String, lines: Int) -> some View {
        background(LandedWordsView(landed: landed, text: text, lines: lines).accessibilityHidden(true))
    }
}

private struct LandedWordsView: UIViewRepresentable {
    let landed: LandedWords?
    let text: String
    let lines: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeUIView(context _: Context) -> LandedWordsProbe {
        // Words that landed before this field was here are old.
        LandedWordsProbe(seen: landed)
    }

    func updateUIView(_ probe: LandedWordsProbe, context _: Context) {
        probe.take(landed, in: text, lines: lines, moves: !reduceMotion)
    }

    static func dismantleUIView(_ probe: LandedWordsProbe, coordinator _: ()) { probe.end() }
}

/// Stands behind a SwiftUI text field, which gives no other way to its `UITextView`. Finding none, it does nothing.
final class LandedWordsProbe: UIView {
    private static let tries = 10

    private var landed: LandedWords?
    private var words: NewWordsMask?
    private weak var field: UITextView?
    private var lines = 1
    private var moves = true
    private var showing: Task<Void, Never>?

    init(seen: LandedWords?) {
        landed = seen
        super.init(frame: .zero)
        isUserInteractionEnabled = false
    }

    @available(*, unavailable) required init?(coder _: NSCoder) { nil }

    func take(_ next: LandedWords?, in text: String, lines: Int, moves: Bool) {
        guard next != landed else {
            // He wrote since: nothing of his waits for a fade.
            if words != nil, text != landed?.text { end() }
            return
        }
        end()
        landed = next
        guard next != nil else { return }
        (self.lines, self.moves) = (lines, moves)
        words = NewWordsMask()
        // Laid out in the pass that gives the field its words, so none shows before its turn.
        setNeedsLayout()
        showing = Task { [weak self] in
            for _ in 0..<Self.tries where self?.field == nil {
                do { try await Task.sleep(for: .milliseconds(16)) } catch { return }
                self?.setNeedsLayout()
            }
            do { try await Task.sleep(for: .seconds(RevealInk.duration)) } catch { return }
            // The field has its last height now.
            self?.scrollToEnd()
            self?.end()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let landed, words != nil else { return }
        let isFirst = field == nil
        guard let field = field ?? fieldInFront(), field.text == landed.text else {
            // He wrote over them already.
            if !isFirst { end() }
            return
        }
        self.field = field
        field.layoutIfNeeded()
        let now = CACurrentMediaTime()
        if isFirst {
            if moves { words?.landed(shownAtRest(landed.range, in: field), at: now) }
            scrollToEnd()
        }
        field.layer.mask = words?.layer(for: field, at: now)
    }

    func end() {
        showing?.cancel()
        field?.layer.mask = nil
        (showing, words, field) = (nil, nil, nil)
    }

    /// What of `range` shows once the field rests on its end: the fade never spends its time on words out of sight.
    private func shownAtRest(_ range: NSRange, in field: UITextView) -> NSRange {
        guard let top = rest(in: field)?.y, top > 0 else { return range }
        // The first line starts at one of its two sides, whichever way it reads.
        let sides = [0, field.bounds.width].compactMap { side in
            field.closestPosition(to: CGPoint(x: side, y: top + 1))
                .map { field.offset(from: field.beginningOfDocument, to: $0) }
        }
        let from = min(max(range.location, sides.min() ?? 0), NSMaxRange(range))
        return NSRange(location: from, length: NSMaxRange(range) - from)
    }

    /// A short way glides; a longer one is a jump, for gliding would rush words past him.
    private func scrollToEnd() {
        guard let field, field.text == landed?.text, let rest = rest(in: field) else { return }
        if lines == .max { showEndOnPage(of: field) }
        let way = abs(rest.y - field.contentOffset.y)
        guard way > 1 else { return }
        field.setContentOffset(CGPoint(x: 0, y: rest.y), animated: moves && way < rest.height)
    }

    /// A field as tall as its words never scrolls: the page it stands on does.
    private func showEndOnPage(of field: UITextView) {
        guard let landed, let end = field.position(from: field.beginningOfDocument, offset: NSMaxRange(landed.range)),
            let page = sequence(first: field as UIView, next: \.superview).dropFirst()
                .lazy.compactMap({ $0 as? UIScrollView }).first
        else { return }
        page.scrollRectToVisible(page.convert(field.caretRect(for: end), from: field), animated: moves)
    }

    /// Where the field stands with the words' end in sight, and its height once it has grown: moved only as far as that needs,
    /// so a text that will fit never moves.
    private func rest(in field: UITextView) -> (y: CGFloat, height: CGFloat)? {
        guard let landed, field.bounds.height > 0,
            let end = field.position(from: field.beginningOfDocument, offset: NSMaxRange(landed.range))
        else { return nil }
        let inset = field.textContainerInset
        let grown = CGFloat(lines) * (field.font?.lineHeight ?? 0) + inset.top + inset.bottom
        let height = max(field.bounds.height, min(field.contentSize.height, grown))
        let caret = field.caretRect(for: end)
        let at = field.contentOffset.y
        let isAbove = caret.minY < at
        let below = min(caret.maxY + inset.bottom, field.contentSize.height) - height
        return (max(0, isAbove ? caret.minY - inset.top : max(at, below)), height)
    }

    /// The editable text view this stands behind, looked for from the nearest view that holds both.
    private func fieldInFront() -> UITextView? {
        guard window != nil else { return nil }
        let middle = convert(CGPoint(x: bounds.midX, y: bounds.midY), to: nil)
        var holder = superview
        while let here = holder {
            if let found = Self.editable(in: here, at: middle) { return found }
            holder = here.superview
        }
        return nil
    }

    private static func editable(in view: UIView, at point: CGPoint) -> UITextView? {
        if let field = view as? UITextView, field.isEditable, field.convert(field.bounds, to: nil).contains(point) {
            return field
        }
        for child in view.subviews { if let found = editable(in: child, at: point) { return found } }
        return nil
    }
}
