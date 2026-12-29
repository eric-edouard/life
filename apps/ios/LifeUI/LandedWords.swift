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
    /// On a text field that takes dictated words: the ones that land fade in where they stand, every other word is left
    /// alone, and the field scrolls to their end. `lines` is the most the field shows.
    public func shows(landed: LandedWords?, lines: Int) -> some View {
        background(LandedWordsView(landed: landed, lines: lines).accessibilityHidden(true))
    }
}

private struct LandedWordsView: UIViewRepresentable {
    let landed: LandedWords?
    let lines: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeUIView(context _: Context) -> LandedWordsProbe {
        // Words that landed before this field was here are old.
        LandedWordsProbe(seen: landed)
    }

    func updateUIView(_ probe: LandedWordsProbe, context _: Context) {
        probe.take(landed, lines: lines, moves: !reduceMotion)
    }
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

    isolated deinit { end() }

    func take(_ next: LandedWords?, lines: Int, moves: Bool) {
        guard next != landed else { return }
        end()
        landed = next
        guard let next else { return }
        (self.lines, self.moves) = (lines, moves)
        var fresh = NewWordsMask()
        if moves { fresh.landed(next.range, at: CACurrentMediaTime()) }
        words = fresh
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
        field.layer.mask = words?.layer(for: field, at: CACurrentMediaTime())
        if isFirst { scrollToEnd() }
    }

    private func end() {
        showing?.cancel()
        field?.layer.mask = nil
        (showing, words, field) = (nil, nil, nil)
    }

    /// Only as far as the words' end needs once the field has grown: a text that will fit never moves.
    private func scrollToEnd() {
        guard let field, let landed, field.text == landed.text, field.bounds.height > 0,
            let end = field.position(from: field.beginningOfDocument, offset: NSMaxRange(landed.range))
        else { return }
        let inset = field.textContainerInset
        let grown = CGFloat(lines) * (field.font?.lineHeight ?? 0) + inset.top + inset.bottom
        let height = max(field.bounds.height, min(field.contentSize.height, grown))
        let caret = field.caretRect(for: end)
        let y = min(caret.maxY + inset.bottom, field.contentSize.height) - height
        let isAbove = caret.minY < field.contentOffset.y
        guard isAbove || y > field.contentOffset.y + 1 else { return }
        field.setContentOffset(CGPoint(x: 0, y: max(0, isAbove ? caret.minY - inset.top : y)), animated: moves)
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
