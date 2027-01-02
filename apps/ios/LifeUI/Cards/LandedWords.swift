import SwiftUI
import UIKit

/// Words a dictation just put in a field: the field's whole text with them, and where they stand in it.
public struct LandedWords: Equatable, Sendable {
    let id = UUID()
    let text: String
    let range: NSRange
    let isFading: Bool

    /// `words` ending at `end` in `text`; `isFading` is false for words he already read there.
    public init(_ words: String, endingAt end: String.Index, in text: String, isFading: Bool = true) {
        self.isFading = isFading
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
        probe.take(landed, in: text, lines: lines, moves: !reduceMotion && landed?.isFading != false)
    }

    static func dismantleUIView(_ probe: LandedWordsProbe, coordinator _: ()) { probe.end() }
}

/// Stands behind a SwiftUI text field, which gives no other way to its UIKit editor.
final class LandedWordsProbe: UIView {
    private static let tries = 10

    private var landed: LandedWords?
    private var words: NewWordsMask?
    private weak var field: UIView?
    private var line: UITextView?
    private var lines = 1
    private var moves = true
    private var showing: Task<Void, Never>?

    init(seen: LandedWords?) {
        landed = seen
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        clipsToBounds = true
    }

    @available(*, unavailable) required init?(coder _: NSCoder) { nil }

    func take(_ next: LandedWords?, in text: String, lines: Int, moves: Bool) {
        guard next != landed else {
            // He wrote since: nothing of his waits for a fade.
            if field != nil || words != nil, text != landed?.text { end() }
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
            if let line = self?.line {
                line.layer.mask = nil
                self?.words = nil
                self?.showing = nil
            } else {
                self?.end()
            }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let landed, words != nil || line != nil else { return }
        let isFirst = field == nil
        guard let field = field ?? fieldInFront(), Self.text(of: field) == landed.text else {
            // He wrote over them already.
            if !isFirst { end() }
            return
        }
        self.field = field
        field.layoutIfNeeded()
        let now = CACurrentMediaTime()
        if let input = field as? UITextField {
            if isFirst, !input.isFirstResponder {
                showOverflow(of: input)
            }
            guard let line else {
                if isFirst, moves { words?.landed(landed.range, at: now) }
                input.layer.mask = words?.layer(for: input, at: now)
                return
            }
            let box = convert(input.textRect(forBounds: input.bounds), from: input)
            line.frame.origin = box.origin
            line.layoutIfNeeded()
            guard let end = line.position(from: line.beginningOfDocument, offset: NSMaxRange(landed.range)) else {
                return
            }
            let shift = min(max(0, line.caretRect(for: end).maxX - box.width), max(0, line.bounds.width - box.width))
            line.frame.origin.x -= shift
            if isFirst, moves {
                let visible =
                    line.closestPosition(to: CGPoint(x: shift, y: line.bounds.midY)) ?? line.beginningOfDocument
                let start = max(landed.range.location, line.offset(from: line.beginningOfDocument, to: visible))
                let length = NSMaxRange(landed.range) - start
                words?.landed(length > 0 ? NSRange(location: start, length: length) : landed.range, at: now)
            }
            line.layer.mask = words?.layer(for: line, at: now)
            return
        }
        guard let field = field as? UITextView else { return }
        if isFirst {
            if moves { words?.landed(shownAtRest(landed.range, in: field), at: now) }
            scrollToEnd()
        }
        field.layer.mask = words?.layer(for: field, at: now)
    }

    /// An idle UITextField truncates its text. Show its attributed line through a clipped, non-editable
    /// viewport until editing begins. The real field keeps all taps, accessibility and selection.
    private func showOverflow(of input: UITextField) {
        guard let text = input.attributedText, text.size().width > input.textRect(forBounds: input.bounds).width else {
            return
        }
        let line = UITextView()
        line.isUserInteractionEnabled = false
        line.isAccessibilityElement = false
        line.backgroundColor = .clear
        line.isEditable = false
        line.isScrollEnabled = false
        line.textContainerInset = .zero
        line.textContainer.lineFragmentPadding = 0
        line.frame.size = CGSize(width: ceil(text.size().width) + 3, height: input.bounds.height)
        line.textContainer.maximumNumberOfLines = 1
        line.attributedText = text
        addSubview(line)
        self.line = line
        input.layer.mask = CALayer()
        input.addTarget(self, action: #selector(end), for: .editingDidBegin)
    }

    @objc func end() {
        (field as? UITextField)?.removeTarget(self, action: #selector(end), for: .editingDidBegin)
        line?.removeFromSuperview()
        line = nil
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
        guard let field = field as? UITextView, field.text == landed?.text, let rest = rest(in: field) else { return }
        defer { if lines == .max { showEndOnPage(of: field) } }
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
        let height =
            lines == .max && field.isScrollEnabled
            ? field.bounds.height : max(field.bounds.height, min(field.contentSize.height, grown))
        let caret = field.caretRect(for: end)
        let at = field.contentOffset.y
        let isAbove = caret.minY < at
        let below = min(caret.maxY + inset.bottom, field.contentSize.height) - height
        return (max(0, isAbove ? caret.minY - inset.top : max(at, below)), height)
    }

    /// The editable text view this stands behind, looked for from the nearest view that holds both.
    private func fieldInFront() -> UIView? {
        guard window != nil else { return nil }
        let middle = convert(CGPoint(x: bounds.midX, y: bounds.midY), to: nil)
        var holder = superview
        while let here = holder {
            if let found = Self.editable(in: here, at: middle) { return found }
            holder = here.superview
        }
        return nil
    }

    private static func text(of field: UIView) -> String? {
        (field as? UITextField)?.text ?? (field as? UITextView)?.text
    }

    private static func editable(in view: UIView, at point: CGPoint) -> UIView? {
        if let field = view as? UITextField, field.isEnabled, field.convert(field.bounds, to: nil).contains(point) {
            return field
        }
        if let field = view as? UITextView, field.isEditable, field.convert(field.bounds, to: nil).contains(point) {
            return field
        }
        for child in view.subviews { if let found = editable(in: child, at: point) { return found } }
        return nil
    }
}
