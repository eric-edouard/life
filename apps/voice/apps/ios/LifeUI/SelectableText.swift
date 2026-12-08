import SwiftUI
import UIKit

/// What a selection's edit menu adds after the system's own (Copy, Look Up, Translate, Share): Ask Life about the
/// words picked, set by the root; a reaction to the answer, set by its entry. Each gets the selected words.
public struct SelectionMenu {
    public let items: @MainActor (String) -> [UIMenuElement]
}

extension EnvironmentValues {
    @Entry public var selectionMenu: SelectionMenu?
}

extension View {
    /// Adds `items` to every selection's edit menu below, after what the views above add.
    public func selectionMenu(_ items: @escaping @MainActor (String) -> [UIMenuElement]) -> some View {
        transformEnvironment(\.selectionMenu) { menu in
            let above = menu
            menu = SelectionMenu { words in (above?.items(words) ?? []) + items(words) }
        }
    }
}

/// Life's words as one native text view: a long press selects in place, with the system's handles and edit menu,
/// as Messages, Notes and the chat apps do. Links open on a tap through `openURL`; a long press on one shows Open and
/// Copy. The one way Life's prose is drawn (`MarkdownView`), so every screen's words select alike.
public struct SelectableText: UIViewRepresentable {
    public let text: NSAttributedString
    @Environment(\.openURL) private var openURL
    @Environment(\.selectionMenu) private var selectionMenu

    public func makeUIView(context: Context) -> UITextView {
        let view = UITextView(usingTextLayoutManager: true)
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.dataDetectorTypes = []
        // Links keep the run's own colour and underline.
        view.linkTextAttributes = [:]
        view.delegate = context.coordinator
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    public func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.openURL = openURL
        context.coordinator.selectionMenu = selectionMenu
        if view.attributedText != text { view.attributedText = text }
    }

    public func sizeThatFits(_ proposal: ProposedViewSize, uiView view: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? UIView.layoutFittingExpandedSize.width
        // Measuring lays the text out: a page's redraw (an overlay starting to close) must not pay it again.
        if let last = context.coordinator.measured, last.width == width, last.text.isEqual(to: text) {
            return CGSize(width: width, height: last.height)
        }
        let height = view.sizeThatFits(CGSize(width: width, height: .infinity)).height
        context.coordinator.measured = (text, width, height)
        return CGSize(width: width, height: height)
    }

    public func makeCoordinator() -> Coordinator { Coordinator() }

    @MainActor public final class Coordinator: NSObject, UITextViewDelegate {
        public var openURL: OpenURLAction?
        public var selectionMenu: SelectionMenu?
        public var measured: (text: NSAttributedString, width: CGFloat, height: CGFloat)?

        public func textView(
            _ view: UITextView, primaryActionFor item: UITextItem, defaultAction: UIAction
        ) -> UIAction? {
            guard case .link(let url) = item.content else { return defaultAction }
            return UIAction { [weak self] _ in self?.openURL?(url) }
        }

        public func textView(
            _ view: UITextView, menuConfigurationFor item: UITextItem, defaultMenu: UIMenu
        ) -> UITextItem.MenuConfiguration? {
            guard case .link(let url) = item.content else { return .init(menu: defaultMenu) }
            let words = (view.attributedText.string as NSString).substring(with: item.range)
            return .init(
                menu: UIMenu(children: [
                    UIAction(title: "Open") { [weak self] _ in
                        self?.openURL?(url)
                    },
                    UIAction(title: "Copy") { _ in
                        UIPasteboard.general.string = URL.lifeRef(url) == nil ? url.absoluteString : words
                    },
                ]))
        }

        public func textView(
            _ view: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]
        ) -> UIMenu? {
            let words = (view.attributedText.string as NSString).substring(with: range)
            let extra = selectionMenu?.items(words) ?? []
            return UIMenu(children: suggestedActions + extra)
        }
    }
}
