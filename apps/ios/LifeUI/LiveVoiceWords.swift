import SwiftUI
import UIKit

/// What is said in a live conversation, his words or Life's, resting on its last line. Words already there never redraw:
/// new ones fade in after them (`NewWordsMask`), however many come at once, and only those in sight. Past `maxHeight` the
/// first lines fade away at the top. Other words (Life's after his) come in as the old ones go.
public struct LiveVoiceWords: View {
    private let words: String
    private let ink: Color
    private let isOpen: Bool
    private let heights: ClosedRange<CGFloat>
    @State private var height: CGFloat?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// `isOpen`: false between two conversations, so one never starts on the words of the last.
    public init(_ words: String, ink: Color, isOpen: Bool, heights: ClosedRange<CGFloat>) {
        (self.words, self.ink, self.isOpen, self.heights) = (words, ink, isOpen, heights)
    }

    public var body: some View {
        LiveVoiceWordsText(words: words, ink: ink, isOpen: isOpen, maxHeight: heights.upperBound) { needed in
            withAnimation(reduceMotion ? nil : Motion.standard) { height = needed }
        }
        .frame(height: min(max(height ?? 0, heights.lowerBound), heights.upperBound))
        // Read from a SwiftUI element of its own: made from the UIKit view, it stays readable once the bar is hidden.
        .accessibilityHidden(true)
        .overlay {
            Color.clear
                .accessibilityElement()
                .accessibilityLabel(words)
                .accessibilityAddTraits(.updatesFrequently)
        }
    }
}

private struct LiveVoiceWordsText: UIViewRepresentable {
    let words: String
    let ink: Color
    let isOpen: Bool
    let maxHeight: CGFloat
    let needs: @MainActor (CGFloat) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeUIView(context _: Context) -> LiveVoiceWordsView { LiveVoiceWordsView() }

    func updateUIView(_ view: LiveVoiceWordsView, context _: Context) {
        view.needs = needs
        view.maxHeight = maxHeight
        view.moves = !reduceMotion
        view.take(
            words, ink: UIColor(ink), font: TypeStep.ownerMessage.uiFont(at: dynamicTypeSize), isOpen: isOpen)
    }

    static func dismantleUIView(_ view: LiveVoiceWordsView, coordinator _: ()) { view.stop() }
}

final class LiveVoiceWordsView: UIView {
    /// The old words are nearly gone when the new ones start.
    private static let leaving: TimeInterval = 0.2
    private static let arrivesAfter: TimeInterval = 0.12
    /// How far up the first lines fade, and the room kept over them while a line glides up.
    private static let topFade: CGFloat = 28

    var needs: (@MainActor (CGFloat) -> Void)?
    var maxHeight: CGFloat = .greatestFiniteMagnitude { didSet { if maxHeight != oldValue { setNeedsLayout() } } }
    var moves = true

    private(set) var shown = NSAttributedString()
    private(set) var text = LiveVoiceWordsView.textView()
    private var isOpen = false
    /// The words that stood here when these came, and how tall; nil once laid out.
    private var change: (before: NSAttributedString, kept: Int)?
    private var tall: CGFloat = 0
    private var fresh = NewWordsMask()
    private var unmasking: Task<Void, Never>?
    private let edge = CAGradientLayer()
    private var fadesTop = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        (edge.startPoint, edge.endPoint) = (CGPoint(x: 0.5, y: 0), CGPoint(x: 0.5, y: 1))
        edge.colors = [UIColor.black.cgColor, UIColor.black.cgColor, UIColor.black.cgColor]
        layer.mask = edge
        addSubview(text)
    }

    @available(*, unavailable) required init?(coder _: NSCoder) { nil }

    func take(_ words: String, ink: UIColor, font: UIFont, isOpen: Bool) {
        let next = NSAttributedString(string: words, attributes: [.font: font, .foregroundColor: ink])
        let isAnother = isOpen && !self.isOpen
        self.isOpen = isOpen
        guard next != shown || isAnother else { return }
        let before = shown
        shown = next
        let kept = isAnother ? 0 : Self.kept(of: before, in: next)
        if kept > 0 {
            text.textStorage.replaceCharacters(
                in: NSRange(location: kept, length: text.textStorage.length - kept),
                with: next.attributedSubstring(from: NSRange(location: kept, length: next.length - kept)))
            // Two changes before one layout: the first says what stood here.
            change = (change?.before ?? before, min(change?.kept ?? kept, kept))
        } else {
            text.attributedText = next
            change = (isAnother ? NSAttributedString() : change?.before ?? before, 0)
        }
        setNeedsLayout()
    }

    /// How much of `before` stays where it is in `next`: nothing when these are other words, or say it in another ink.
    static func kept(of before: NSAttributedString, in next: NSAttributedString) -> Int {
        guard before.length > 0, next.length > 0,
            before.attributes(at: 0, effectiveRange: nil) as NSDictionary
                == next.attributes(at: 0, effectiveRange: nil) as NSDictionary
        else { return 0 }
        let same = before.string.commonPrefix(with: next.string, options: .literal).utf16.count
        // A word the transcriber heard better changes the end of what stands; a new sentence shares a few letters at most.
        return same * 2 >= before.length ? same : 0
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0 else { return }
        let before = tall
        if change != nil || text.bounds.width != bounds.width {
            tall = ceil(text.sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height)
            text.bounds.size = CGSize(width: bounds.width, height: tall)
        }
        text.center = CGPoint(x: bounds.midX, y: bounds.maxY - tall / 2)
        if let change {
            self.change = nil
            text.layoutIfNeeded()
            arrive(change.before, wasTall: before, kept: change.kept)
        }
        fadeTop()
        needs.map { needs in
            guard tall != before else { return }
            let tall = tall
            Task { needs(tall) }
        }
    }

    private func arrive(_ before: NSAttributedString, wasTall: CGFloat, kept: Int) {
        let grew = tall - wasTall
        // Up by a line or two the words glide; a long way, those that leave fade where they stand: nothing rushes past.
        let isNear = kept > 0 && grew < maxHeight
        if !isNear, before.length > 0 { leave(before, tall: wasTall) }
        if kept == 0 { fresh = NewWordsMask() }
        guard moves else {
            guard !isNear else { return }
            text.alpha = 0
            UIView.animate(withDuration: Self.leaving, delay: Self.arrivesAfter) { self.text.alpha = 1 }
            return
        }
        if isNear, grew != 0 {
            let at = text.layer.presentation()?.affineTransform().ty ?? 0
            text.transform = CGAffineTransform(translationX: 0, y: at + grew)
            UIView.animate(springDuration: 0.3, bounce: 0, options: .beginFromCurrentState) {
                self.text.transform = .identity
            }
        } else if !isNear {
            text.layer.removeAllAnimations()
            text.transform = .identity
        }
        let from = max(kept, firstInSight())
        let now = CACurrentMediaTime()
        if !isNear || shown.length - from > NewWordsMask.most {
            fresh.landed(
                NSRange(location: from, length: shown.length - from),
                at: now + (isNear || before.length == 0 ? 0 : Self.arrivesAfter))
        } else {
            fresh.grew(from: from, to: shown.length, at: now)
        }
        maskFresh()
    }

    /// Where the words in sight start, once this is as tall as it gets.
    private func firstInSight() -> Int {
        let top = tall - maxHeight
        guard top > 0 else { return 0 }
        // The first line starts at one of its two sides, whichever way it reads.
        return [0, text.bounds.width].compactMap { side in
            text.closestPosition(to: CGPoint(x: side, y: top + 1))
                .map { text.offset(from: text.beginningOfDocument, to: $0) }
        }.min() ?? 0
    }

    private func leave(_ words: NSAttributedString, tall: CGFloat) {
        let old = Self.textView()
        old.attributedText = words
        old.bounds.size = CGSize(width: bounds.width, height: tall)
        old.center = CGPoint(x: bounds.midX, y: bounds.maxY - tall / 2)
        old.autoresizingMask = .flexibleTopMargin
        insertSubview(old, belowSubview: text)
        UIView.animate(withDuration: Self.leaving, animations: { old.alpha = 0 }) { _ in old.removeFromSuperview() }
    }

    private func maskFresh() {
        let now = CACurrentMediaTime()
        text.layer.mask = fresh.layer(for: text, at: now)
        unmasking?.cancel()
        guard let ends = fresh.ends else { return }
        unmasking = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(ends - now)) } catch { return }
            self?.maskFresh()
        }
    }

    func stop() { unmasking?.cancel() }

    private func fadeTop() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let area = CGRect(
            x: -RevealInk.overhang, y: -Self.topFade, width: bounds.width + 2 * RevealInk.overhang,
            height: bounds.height + Self.topFade)
        edge.frame = area
        let share = Self.topFade / max(area.height, 1)
        edge.locations = [NSNumber(value: share), NSNumber(value: min(1, 2 * share)), 1]
        CATransaction.commit()
        guard fadesTop != (tall > maxHeight + 1) else { return }
        fadesTop.toggle()
        let first: UIColor = fadesTop ? .clear : .black
        edge.colors = [first.cgColor, UIColor.black.cgColor, UIColor.black.cgColor]
    }

    private static func textView() -> UITextView {
        let view = UITextView()
        (view.isEditable, view.isSelectable, view.isScrollEnabled) = (false, false, false)
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.isAccessibilityElement = false
        return view
    }
}

#Preview("Live voice words, long") {
    LiveVoiceWords(
        String(repeating: "Then we walk along the river and find somewhere quiet to eat. ", count: 8),
        ink: Palette.ai, isOpen: true, heights: 50...98
    )
    .padding()
}
