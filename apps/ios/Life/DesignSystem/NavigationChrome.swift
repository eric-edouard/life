import LifeUI
import SwiftUI
import UIKit

/// A native navigation-bar Back button for screens whose Back action is not a plain `NavigationStack` pop
/// (`PluginChatPage` while confirming leave, `OnboardingFlowView`, `BrowserTurnPage`, Vault Sync's unconfirmed step).
/// Uses the system's own `chevron.backward` symbol at `.semibold` weight and system label color inside
/// `.topBarLeading` + `.prefersVerticalRail()` so it matches the system's stack Back button on iPhone and in every
/// iPhone Duo pose.
struct ToolbarBackItem: ToolbarContent {
    var label: String = GlanceCopy.back
    var accessibilityID: String? = nil
    let action: () -> Void

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            backButton
        }
        .prefersVerticalRail()
    }

    @ViewBuilder private var backButton: some View {
        let button = Button(action: action) {
            Image(systemName: "chevron.backward")
                .font(.body.weight(.semibold))
                .foregroundStyle(Color(UIColor.label))
        }
        .accessibilityLabel(label)
        if let accessibilityID {
            button.accessibilityIdentifier(accessibilityID)
        } else {
            button
        }
    }
}

extension View {
    /// Keeps the native navigation bar visible while replacing Back with a confirming action (e.g. Vault Sync's
    /// unconfirmed write step where leaving drops both visible keys).
    func interceptingBack(_ isIntercepted: Bool, action: @escaping () -> Void) -> some View {
        modifier(InterceptingBackNavigation(isIntercepted: isIntercepted, action: action))
    }

    /// Lets a rightward horizontal swipe from the middle of a plain-pushed chat pop the page even when its scroll view
    /// or message gestures compete with UIKit's content pop recognizer.
    func midScreenSwipeBack() -> some View {
        background { MidScreenSwipeBackHost() }
    }

    /// Intercepts left-edge swipe-back before UIKit's hidden-back-button recognizer swallows it, so a page that confirms
    /// before leaving (`PluginChatPage`) runs `action` in every pose (including Duo `openUpright`).
    func interceptEdgeSwipeBack(when active: Bool, action: @escaping () -> Void) -> some View {
        background {
            if active {
                EdgeSwipeInterceptHost(action: action)
            }
        }
    }
}

private struct InterceptingBackNavigation: ViewModifier {
    let isIntercepted: Bool
    let action: () -> Void

    func body(content: Content) -> some View {
        content
            .navigationBarBackButtonHidden(isIntercepted)
            .toolbar {
                if isIntercepted {
                    ToolbarBackItem(action: action)
                }
            }
    }
}

private struct EdgeSwipeInterceptHost: UIViewControllerRepresentable {
    let action: () -> Void
    func makeUIViewController(context: Context) -> Controller { Controller(action: action) }
    func updateUIViewController(_ controller: Controller, context: Context) { controller.action = action }
    static func dismantleUIViewController(_ controller: Controller, coordinator: ()) { controller.tearDown() }

    final class Controller: UIViewController, UIGestureRecognizerDelegate {
        var action: () -> Void
        private let edgePan = UIScreenEdgePanGestureRecognizer()

        init(action: @escaping () -> Void) {
            self.action = action
            super.init(nibName: nil, bundle: nil)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard edgePan.view == nil, let navView = navigationController?.view else { return }
            edgePan.edges = .left
            edgePan.delegate = self
            edgePan.addTarget(self, action: #selector(handle(_:)))
            navView.addGestureRecognizer(edgePan)
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            tearDown()
        }

        func tearDown() { edgePan.view?.removeGestureRecognizer(edgePan) }

        @objc private func handle(_ recognizer: UIScreenEdgePanGestureRecognizer) {
            guard recognizer.state == .ended, let view = recognizer.view else { return }
            let moved = recognizer.translation(in: view).x
            let speed = recognizer.velocity(in: view).x
            if moved > 60 || speed > 300 { action() }
        }

        func gestureRecognizer(
            _: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer
        ) -> Bool { true }
    }
}

private struct MidScreenSwipeBackHost: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Controller { Controller() }
    func updateUIViewController(_ controller: Controller, context: Context) {}
    static func dismantleUIViewController(_ controller: Controller, coordinator: ()) { controller.tearDown() }

    final class Controller: UIViewController {
        private var midScreenPop: MidScreenPop?

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard let navigationController,
                navigationController.topViewController?.preferredTransition == nil,
                midScreenPop == nil
            else { return }
            midScreenPop = MidScreenPop(pages: navigationController)
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            tearDown()
        }

        func tearDown() {
            midScreenPop?.remove()
            midScreenPop = nil
        }
    }
}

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
