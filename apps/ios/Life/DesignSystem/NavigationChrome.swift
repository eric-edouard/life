import LifeUI
import SwiftUI
import UIKit

extension View {
    /// Shared navigation-bar rule for pushed pages and flows that draw their own floating top header off-rail
    /// (`ChatPageBar`, `PluginChatPage`, `OnboardingFlowView`). On iPhone Duo poses with a right vertical sidebar,
    /// keeps the native navigation bar visible so Back/Close sit on the rail; elsewhere hides the system bar and
    /// optionally keeps swipe-back alive. Pass `interceptingBack` when leaving requires confirmation before popping
    /// (e.g. `PluginChatPage`) so the rail's Back button runs that check without letting UIKit pop first.
    func customHeaderBackNavigation(
        handlesSwipe: Bool = true,
        interceptingBack: (() -> Void)? = nil,
        onWillDisappear: @escaping () -> Void = {}
    ) -> some View {
        modifier(
            CustomHeaderBackNavigation(
                handlesSwipe: handlesSwipe,
                interceptingBack: interceptingBack,
                onWillDisappear: onWillDisappear))
    }

    /// Keeps the native navigation bar visible while replacing Back with a confirming action (e.g. Vault Sync's
    /// unconfirmed write step where leaving drops both visible keys).
    func interceptingBack(_ isIntercepted: Bool, action: @escaping () -> Void) -> some View {
        modifier(InterceptingBackNavigation(isIntercepted: isIntercepted, action: action))
    }
}

private struct InterceptingBackNavigation: ViewModifier {
    let isIntercepted: Bool
    let action: () -> Void
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar

    func body(content: Content) -> some View {
        content
            .navigationBarBackButtonHidden(isIntercepted)
            .toolbar {
                if isIntercepted {
                    if hasTrailingSideBar {
                        RailBackItem(action: action)
                    } else {
                        ToolbarItem(placement: .topBarLeading) {
                            Button(action: action) {
                                Glyph(.back)
                            }
                            .accessibilityLabel(GlanceCopy.back)
                        }
                    }
                }
            }
    }
}

private struct CustomHeaderBackNavigation: ViewModifier {
    let handlesSwipe: Bool
    let interceptingBack: (() -> Void)?
    let onWillDisappear: () -> Void
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar

    func body(content: Content) -> some View {
        content
            .toolbar(hasTrailingSideBar ? .visible : .hidden, for: .navigationBar)
            .navigationBarBackButtonHidden(hasTrailingSideBar && interceptingBack != nil)
            .toolbar {
                if let interceptingBack {
                    RailBackItem(action: interceptingBack)
                }
            }
            .background {
                if !hasTrailingSideBar && handlesSwipe {
                    SwipesBackWithoutBar(onWillDisappear: onWillDisappear)
                }
            }
    }
}

/// On-screen circular `Glass.bar` Back button for screens with a custom floating top header (`ChatPageBar`,
/// `PluginChatPage`, `OnboardingFlowView`). Automatically hides on iPhone Duo poses with a right vertical sidebar
/// (`hasTrailingSideBar`), where the native rail holds Back.
struct InlineBackButton: View {
    var label: String = GlanceCopy.back
    var markSize: CGFloat? = nil
    let action: () -> Void
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar

    var body: some View {
        if !hasTrailingSideBar {
            Button(action: action) {
                mark
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .glassEffect(.bar.interactive(), in: .circle)
            .accessibilityLabel(label)
        }
    }

    @ViewBuilder private var mark: some View {
        if let markSize {
            Glyph(.back, size: markSize)
        } else {
            Glyph(.back)
        }
    }
}

/// A non-stack Back button on iPhone Duo's right vertical sidebar (`OnboardingFlowView`, `BrowserTurnPage`).
struct RailBackItem: ToolbarContent {
    var label: String = GlanceCopy.back
    var accessibilityID: String? = nil
    let action: () -> Void
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar

    var body: some ToolbarContent {
        if hasTrailingSideBar {
            ToolbarItem(placement: .topBarLeading) {
                backButton
            }
            .prefersVerticalRail()
        }
    }

    @ViewBuilder private var backButton: some View {
        let button = Button(action: action) {
            Glyph(.back)
        }
        .accessibilityLabel(label)
        if let accessibilityID {
            button.accessibilityIdentifier(accessibilityID)
        } else {
            button
        }
    }
}

/// The system refuses its swipe back on a page whose bar or Back is hidden (a chat's, search's): this keeps the edge
/// pop enabled and, for plain-pushed pages without a zoom transition, lets a mid-screen rightward swipe pop too.
struct SwipesBackWithoutBar: UIViewControllerRepresentable {
    var onWillDisappear: () -> Void = {}

    func makeUIViewController(context: Context) -> Controller { Controller(onWillDisappear: onWillDisappear) }
    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.onWillDisappear = onWillDisappear
    }
    static func dismantleUIViewController(_ controller: Controller, coordinator: ()) { controller.tearDown() }

    final class Controller: UIViewController {
        var onWillDisappear: () -> Void
        private var allowances: [SwipeAllowance] = []
        private var midScreenPop: MidScreenPop?

        init(onWillDisappear: @escaping () -> Void) {
            self.onWillDisappear = onWillDisappear
            super.init(nibName: nil, bundle: nil)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard allowances.isEmpty, let navigationController else { return }
            allowances = [
                navigationController.interactivePopGestureRecognizer,
                navigationController.interactiveContentPopGestureRecognizer,
            ].compactMap(\.self).map {
                SwipeAllowance(swipe: $0, pages: navigationController)
            }
            if navigationController.topViewController?.preferredTransition == nil, midScreenPop == nil {
                midScreenPop = MidScreenPop(pages: navigationController)
            }
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            onWillDisappear()
            tearDown()
        }

        func tearDown() {
            for allowance in allowances { allowance.giveBack() }
            allowances = []
            midScreenPop?.remove()
            midScreenPop = nil
        }
    }
}

/// A rightward horizontal swipe from the middle of a plain-pushed chat pops it when the system's content pop is
/// withheld behind a hidden navigation bar.
private final class MidScreenPop: NSObject, UIGestureRecognizerDelegate {
    private let pan = UIPanGestureRecognizer()
    private weak var pages: UINavigationController?

    init(pages: UINavigationController) {
        self.pages = pages
        super.init()
        pan.maximumNumberOfTouches = 1
        pan.delegate = self
        pan.addTarget(self, action: #selector(handle(_:)))
        pages.view.addGestureRecognizer(pan)
    }

    func remove() { pan.view?.removeGestureRecognizer(pan) }

    @objc private func handle(_ recognizer: UIPanGestureRecognizer) {
        guard recognizer.state == .ended, let pages, pages.viewControllers.count > 1,
            pages.transitionCoordinator == nil
        else { return }
        let moved = recognizer.translation(in: pages.view).x
        let speed = recognizer.velocity(in: pages.view).x
        if moved > 60 || speed > 400 { pages.popViewController(animated: true) }
    }

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard let pages, pages.viewControllers.count > 1, pages.transitionCoordinator == nil,
            let pan = recognizer as? UIPanGestureRecognizer
        else { return false }
        // Let the system's interactive edge pop own the left edge, and never steal drags from an editable composer.
        let location = pan.location(in: pages.view)
        guard location.x >= 30 else { return false }
        if let hit = pages.view.hitTest(location, with: nil),
            sequence(first: hit as UIResponder?, next: { $0?.next }).contains(where: {
                ($0 as? UITextView)?.isEditable == true || $0 is UITextField
            })
        {
            return false
        }
        let speed = pan.velocity(in: pages.view)
        return speed.x > 0 && abs(speed.x) > 1.5 * abs(speed.y)
    }

    func gestureRecognizer(
        _: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer
    ) -> Bool {
        guard let pages, other !== pan, other is UIPanGestureRecognizer, let view = other.view else { return false }
        return view !== pages.view && view.isDescendant(of: pages.view) && !(view is UIScrollView)
    }

    func gestureRecognizer(
        _: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
        other is UIPanGestureRecognizer && other.view is UIScrollView && !(other.view is UITextView)
    }
}

/// Stands before one swipe's own delegate and answers whether it may begin while the system bar is hidden.
private final class SwipeAllowance: NSObject, UIGestureRecognizerDelegate {
    private let swipe: UIGestureRecognizer
    private let before: (any UIGestureRecognizerDelegate)?
    private weak var pages: UINavigationController?

    init(swipe: UIGestureRecognizer, pages: UINavigationController) {
        self.swipe = swipe
        self.pages = pages
        before = swipe.delegate
        super.init()
        swipe.isEnabled = true
        swipe.delegate = self
    }

    func giveBack() {
        if swipe.delegate === self { swipe.delegate = before }
    }

    func gestureRecognizer(_: UIGestureRecognizer, shouldReceive _: UITouch) -> Bool {
        true
    }

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard (pages?.viewControllers.count ?? 0) > 1, pages?.transitionCoordinator == nil else { return false }
        guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
        let speed = pan.velocity(in: pan.view)
        return speed.x > 0 && abs(speed.x) > abs(speed.y)
    }

    func gestureRecognizer(
        _: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
        other is UIPanGestureRecognizer && other.view is UIScrollView && !(other.view is UITextView)
    }
}
