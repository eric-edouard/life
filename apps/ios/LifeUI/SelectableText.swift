import SwiftUI
import UIKit

/// What a selection's edit menu adds after the system's own (Copy, Look Up, Translate, Share): Ask Life about the
/// words picked, set by the root; a reaction to the answer, set by its entry. Each gets the selected words.
@MainActor final class SelectionMenu {
    var above: SelectionMenu?
    var actions: ((String) -> [UIMenuElement])?

    func items(_ words: String) -> [UIMenuElement] {
        (above?.items(words) ?? []) + (actions?(words) ?? [])
    }
}

/// Keep each menu stable across parent updates so keyboard animation doesn't
/// invalidate every native text view in the thread. Resolve actions at selection time.
private struct AddSelectionMenu: ViewModifier {
    @Environment(\.selectionMenu) private var above
    @State private var menu = SelectionMenu()
    let items: @MainActor (String) -> [UIMenuElement]

    func body(content: Content) -> some View {
        menu.above = above
        menu.actions = items
        return content.environment(\.selectionMenu, menu)
    }
}

extension EnvironmentValues {
    @Entry var selectionMenu: SelectionMenu?
}

extension View {
    /// Adds `items` to every selection's edit menu below, after what the views above add.
    public func selectionMenu(_ items: @escaping @MainActor (String) -> [UIMenuElement]) -> some View {
        modifier(AddSelectionMenu(items: items))
    }
}

private let textWidthEpsilon: CGFloat = 0.001

/// The view Life's words are drawn in.
final class WidthSyncedTextView: UITextView {
    /// Words added to these fade in (`NewWordsMask`).
    var revealsNewWords = false
    private var newWords = NewWordsMask()
    private var unmasking: Task<Void, Never>?

    /// The one way it takes words.
    func take(_ words: NSAttributedString) {
        if revealsNewWords {
            newWords.grew(from: textStorage.length, to: words.length, at: CACurrentMediaTime())
        }
        attributedText = words
    }

    override func layoutSubviews() {
        if bounds.width > 0 { wrap(at: bounds.width) }
        super.layoutSubviews()
        if newWords.ends != nil { maskNewWords() }
    }

    /// In the same pass as the words' own layout, so none shows before its turn.
    private func maskNewWords() {
        let now = CACurrentMediaTime()
        layer.mask = newWords.layer(for: self, at: now)
        unmasking?.cancel()
        guard let ends = newWords.ends else { return }
        unmasking = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(ends - now)) } catch { return }
            self?.maskNewWords()
        }
    }
}

extension UITextView {
    /// Wraps the words at `width`. SwiftUI may ask a height for a width it never gives the view, whose bounds then don't
    /// change: the layout asked for here wraps them at the view's own width again before they draw.
    fileprivate func wrap(at width: CGFloat) {
        guard abs(textContainer.size.width - width) > textWidthEpsilon else { return }
        textContainer.size = CGSize(width: width, height: .greatestFiniteMagnitude)
        if width != bounds.width { setNeedsLayout() }
    }
}

/// Life's words as one native text view: a long press selects in place, with the system's handles and edit menu,
/// as Messages, Notes and the chat apps do. Links open on a tap through `openURL`; a long press on one shows Open and
/// Copy. The one way Life's prose is drawn (`MarkdownView`), so every screen's words select alike.
struct SelectableText: UIViewRepresentable {
    let text: NSAttributedString
    /// An answer being written: the words added to it fade in from left to right.
    var revealsNewWords = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL
    @Environment(\.selectionMenu) private var selectionMenu

    /// Creates the TextKit 2 `UITextView` shared by `makeUIView` and height tests.
    internal static func makeTextView() -> WidthSyncedTextView {
        // TextKit 2 is the default. `init(usingTextLayoutManager:)` never sets a Swift subclass's own properties: a crash.
        let view = WidthSyncedTextView(frame: .zero, textContainer: nil)
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        // Keep the text container width synced explicitly in `sizeThatFits` (avoiding a second layout pass on draw)
        // and open-ended vertically so sub-pixel rounding never drops a trailing line.
        view.textContainer.widthTracksTextView = false
        view.textContainer.heightTracksTextView = false
        view.textContainer.size.height = .greatestFiniteMagnitude
        view.clipsToBounds = false
        view.dataDetectorTypes = []
        // Links keep the run's own colour and underline.
        view.linkTextAttributes = [:]
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func makeUIView(context: Context) -> WidthSyncedTextView {
        let view = Self.makeTextView()
        // Before it is measured, which may give it its first words.
        view.revealsNewWords = revealsNewWords && !reduceMotion
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: WidthSyncedTextView, context: Context) {
        view.revealsNewWords = revealsNewWords && !reduceMotion
        context.coordinator.openURL = openURL
        context.coordinator.selectionMenu = selectionMenu
        // Compare against the last string we handed UIKit, not `view.attributedText`: reading it copies
        // `NSTextStorage`, and normalized default attributes can trigger a full TextKit 2 relayout every pass.
        if let assigned = context.coordinator.assigned, assigned === text || assigned.isEqual(to: text) {
            return
        }
        view.take(text)
        context.coordinator.assigned = text
    }

    /// One text's height at its few most recent widths: keeps SwiftUI layout passes O(1) while preventing
    /// unbounded growth during continuous Mac window resizing.
    private final class Heights {
        private static let maxEntries = 8
        private var entries: [(width: CGFloat, height: CGFloat)] = []

        func height(for width: CGFloat) -> CGFloat? {
            entries.first { $0.width == width }?.height
        }

        func store(_ height: CGFloat, for width: CGFloat) {
            if let index = entries.firstIndex(where: { $0.width == width }) {
                entries[index].height = height
                return
            }
            if entries.count >= Self.maxEntries { entries.removeFirst() }
            entries.append((width: width, height: height))
        }
    }

    private static let heightCache: NSCache<NSAttributedString, Heights> = {
        let cache = NSCache<NSAttributedString, Heights>()
        cache.countLimit = 600
        return cache
    }()

    /// Shared-cache TextKit 2 height measurement using the drawing `UITextView`'s own `NSTextLayoutManager`,
    /// so layout performed to measure at `width` is reused directly on draw without laying out twice.
    internal static func measureHeight(
        of text: NSAttributedString,
        width: CGFloat,
        in view: WidthSyncedTextView,
        assigned: inout NSAttributedString?
    ) -> CGFloat {
        guard text.length > 0, width > 0, width.isFinite else { return 0 }
        let heights = heightCache.object(forKey: text) ?? Heights()
        if let hit = heights.height(for: width) {
            // SwiftUI can probe several widths and keep the original bounds. A hit needs no
            // TextKit layout. layoutSubviews wraps at the actual width if the bounds change.
            return hit
        }
        view.wrap(at: width)
        if !(assigned === text || assigned?.isEqual(to: text) == true) {
            view.take(text)
            assigned = text
        }
        let rawHeight: CGFloat
        if let manager = view.textLayoutManager {
            manager.ensureLayout(for: manager.documentRange)
            rawHeight = manager.usageBoundsForTextContainer.maxY
        } else {
            rawHeight = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        }
        let height = ceil(rawHeight)
        heights.store(height, for: width)
        heightCache.setObject(heights, forKey: text)
        return height
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: WidthSyncedTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        if let last = context.coordinator.measured, abs(last.width - width) <= textWidthEpsilon,
            last.text === text || last.text.isEqual(to: text)
        {
            return CGSize(width: width, height: last.height)
        }
        let height = Self.measureHeight(of: text, width: width, in: uiView, assigned: &context.coordinator.assigned)
        context.coordinator.measured = (text, width, height)
        return CGSize(width: width, height: height)
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var openURL: OpenURLAction?
        var selectionMenu: SelectionMenu?
        var assigned: NSAttributedString?
        var measured: (text: NSAttributedString, width: CGFloat, height: CGFloat)?

        func textView(
            _ view: UITextView, primaryActionFor item: UITextItem, defaultAction: UIAction
        ) -> UIAction? {
            guard case .link(let url) = item.content else { return defaultAction }
            return UIAction { [weak self] _ in self?.openURL?(url) }
        }

        func textView(
            _ view: UITextView, menuConfigurationFor item: UITextItem, defaultMenu: UIMenu
        ) -> UITextItem.MenuConfiguration? {
            guard case .link(let url) = item.content else { return .init(menu: defaultMenu) }
            let words = (view.attributedText.string as NSString).substring(with: item.range)
            return .init(
                menu: UIMenu(children: [
                    UIAction(title: GlanceCopy.open) { [weak self] _ in
                        self?.openURL?(url)
                    },
                    UIAction(title: GlanceCopy.copy) { _ in
                        UIPasteboard.general.string = URL.lifeRef(url) == nil ? url.absoluteString : words
                    },
                ]))
        }

        func textView(
            _ view: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]
        ) -> UIMenu? {
            let words = (view.attributedText.string as NSString).substring(with: range)
            let extra = selectionMenu?.items(words) ?? []
            return UIMenu(children: suggestedActions + extra)
        }
    }
}
