import LifeNavigation
import SwiftUI
import UIKit

/// The tabs wherever Life draws its own bar: every page stays mounted in the window, and a change of tab only shows one
/// and hides the others. The system's `TabView` takes the whole page out of the window and puts it back at each tap, three
/// times the work (measured 27 Dec 2026); it stays for the Duo's rail alone.
struct TabStack<Page: View>: View {
    let selection: AppTab
    @ViewBuilder let page: (AppTab) -> Page

    var body: some View {
        // Each page follows the keyboard by itself. The stack resized too, the field would jump behind a keyboard going down.
        TabStackPages(selection: selection, page: page).ignoresSafeArea()
    }
}

private struct TabStackPages<Page: View>: UIViewControllerRepresentable {
    let selection: AppTab
    let page: (AppTab) -> Page

    func makeUIViewController(context: Context) -> TabStackController<Page> { TabStackController(page: page) }

    func updateUIViewController(_ stack: TabStackController<Page>, context: Context) {
        stack.show(selection, as: page(selection))
    }
}

private final class TabStackController<Page: View>: UIViewController {
    private let pages: [(tab: AppTab, controller: UIHostingController<Page>)]
    private var shown: AppTab?

    init(page: (AppTab) -> Page) {
        pages = AppTab.allCases.map { ($0, UIHostingController(rootView: page($0))) }
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

    override func viewDidLoad() {
        super.viewDidLoad()
        for (_, controller) in pages {
            addChild(controller)
            controller.view.frame = view.bounds
            controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            controller.view.backgroundColor = .clear
            view.addSubview(controller.view)
            controller.didMove(toParent: self)
        }
    }

    /// Only the page in front is drawn anew with the root; the others are when he comes to them.
    func show(_ selection: AppTab, as page: Page) {
        for (tab, controller) in pages where tab == selection { controller.rootView = page }
        guard shown != selection else { return }
        shown = selection
        for (tab, controller) in pages {
            let isShown = tab == selection
            // Only the page he sees lays itself out for the keyboard.
            controller.safeAreaRegions = isShown ? .all : .container
            controller.view.isHidden = !isShown
        }
    }
}

extension View {
    /// A tab's root: whether it is the page in front, told to its rows and to `changed`. Read here and not by the tab, whose
    /// whole list a change of tab would draw again.
    func tabRoot(_ tab: AppTab, changed: @escaping (_ isTop: Bool) -> Void) -> some View {
        modifier(TabRoot(tab: tab, changed: changed))
    }
}

private struct TabRoot: ViewModifier {
    let tab: AppTab
    let changed: (Bool) -> Void
    @Environment(OutsideThreadDoor.self) private var door

    func body(content: Content) -> some View {
        let isTop = door.isTopLayer(nil, in: tab)
        content.environment(\.isTopLayer, isTop)
            .onChange(of: isTop, initial: true) { changed(isTop) }
    }
}
