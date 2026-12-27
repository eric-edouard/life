import CoreText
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

/// Life's words as one native text view: a long press selects in place, with the system's handles and edit menu,
/// as Messages, Notes and the chat apps do. Links open on a tap through `openURL`; a long press on one shows Open and
/// Copy. The one way Life's prose is drawn (`MarkdownView`), so every screen's words select alike.
struct SelectableText: UIViewRepresentable {
    let text: NSAttributedString
    @Environment(\.openURL) private var openURL
    @Environment(\.selectionMenu) private var selectionMenu

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView(usingTextLayoutManager: true)
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        // The height given is CoreText's, a fraction of a point under TextKit's: a container that ends at the view's
        // edge drops the last line whole (the owner's brief, 27 Dec 2026). Open-ended, every line draws.
        view.textContainer.heightTracksTextView = false
        view.textContainer.size.height = .greatestFiniteMagnitude
        view.clipsToBounds = false
        view.dataDetectorTypes = []
        // Links keep the run's own colour and underline.
        view.linkTextAttributes = [:]
        view.delegate = context.coordinator
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.openURL = openURL
        context.coordinator.selectionMenu = selectionMenu
        // Compare against the last string we handed UIKit, not `view.attributedText`: reading it copies
        // `NSTextStorage`, and normalized default attributes can trigger a full TextKit 2 relayout every pass.
        if let assigned = context.coordinator.assigned, assigned === text || assigned.isEqual(to: text) {
            return
        }
        view.attributedText = text
        context.coordinator.assigned = text
    }

    /// One text's height at each rounded width: a layout pass asks for several, so keeping only the last one measured
    /// every text again on each pass.
    private final class Heights {
        var byWidth: [CGFloat: CGFloat] = [:]
    }

    private static let heightCache: NSCache<NSAttributedString, Heights> = {
        let cache = NSCache<NSAttributedString, Heights>()
        cache.countLimit = 600
        return cache
    }()

    /// Fast, shared-cache CoreText height measurement (avoids eager TextKit 2 `_performTextKit2LayoutCalculation`
    /// on the main thread during SwiftUI `sizeThatFits` passes while scrolling).
    private static func measureHeight(of text: NSAttributedString, width: CGFloat) -> CGFloat {
        guard text.length > 0, width > 0 else { return 0 }
        let roundedWidth = width.rounded(.toNearestOrAwayFromZero)
        let heights = heightCache.object(forKey: text) ?? Heights()
        if let hit = heights.byWidth[roundedWidth] { return hit }
        let framesetter = CTFramesetterCreateWithAttributedString(text)
        let fit = CTFramesetterSuggestFrameSizeWithConstraints(
            framesetter,
            CFRange(location: 0, length: 0),
            nil,
            CGSize(width: width, height: .greatestFiniteMagnitude),
            nil
        )
        let height = ceil(fit.height)
        heights.byWidth[roundedWidth] = height
        heightCache.setObject(heights, forKey: text)
        return height
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView _: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? UIView.layoutFittingExpandedSize.width
        if let last = context.coordinator.measured, abs(last.width - width) < 0.5,
            last.text === text || last.text.isEqual(to: text)
        {
            return CGSize(width: width, height: last.height)
        }
        let height = Self.measureHeight(of: text, width: width)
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
