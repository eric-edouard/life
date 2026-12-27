import LifeNavigation
import LifeUI
import SwiftUI
import UIKit

/// Life and Messaging side by side as direct child `UIHostingController`s on a plain `UIView` container (NO enclosing
/// `UIScrollView`): horizontal swipes glide both tabs 1:1 via `UIPanGestureRecognizer` + `CGAffineTransform` and an
/// interruptible spring `UIViewPropertyAnimator`, while keeping Apple's 100% native `UIHostingController` keyboard
/// avoidance, `.safeAreaBar(edge: .bottom)` scroll push-up, and 0-frame-lag interactive swipe-down dismissal intact.
struct TabPager<Life: View, Messaging: View>: View {
    let isSwipeEnabled: Bool
    @Binding var selection: AppTab
    @ViewBuilder let life: () -> Life
    @ViewBuilder let messaging: () -> Messaging

    var body: some View {
        PagerController(
            isSwipeEnabled: isSwipeEnabled,
            selection: $selection,
            life: life(),
            messaging: messaging()
        )
        // The child hosting controllers already follow the keyboard. Resizing the pager too makes the
        // composer jump to the bottom behind the keyboard as soon as dismissal starts.
        .ignoresSafeArea()
    }
}

private struct PagerController<Life: View, Messaging: View>: UIViewControllerRepresentable {
    let isSwipeEnabled: Bool
    @Binding var selection: AppTab
    let life: Life
    let messaging: Messaging

    func makeUIViewController(context: Context) -> PagerHostController<Life, Messaging> {
        PagerHostController(
            initialTab: selection,
            isSwipeEnabled: isSwipeEnabled,
            life: life,
            messaging: messaging,
            onSelect: { selection = $0 }
        )
    }

    func updateUIViewController(_ host: PagerHostController<Life, Messaging>, context: Context) {
        host.onSelect = { selection = $0 }
        host.update(life: life, messaging: messaging, isSwipeEnabled: isSwipeEnabled, selection: selection)
    }
}

private final class PagerHostController<Life: View, Messaging: View>: UIViewController, UIGestureRecognizerDelegate {
    let lifeController: UIHostingController<Life>
    let messagingController: UIHostingController<Messaging>
    var onSelect: (AppTab) -> Void

    private var displayed: AppTab {
        didSet { if oldValue != displayed { updateKeyboardAvoidance() } }
    }

    // Both tabs stay mounted. Only the visible thread needs to relayout for the keyboard.
    private func updateKeyboardAvoidance() {
        lifeController.safeAreaRegions = displayed == .life ? .all : .container
        messagingController.safeAreaRegions = displayed == .messaging ? .all : .container
    }

    private var isSwipeEnabled: Bool
    private var panRecognizer: UIPanGestureRecognizer?
    private var isDragging = false
    private var dragStartProgress: CGFloat = 0
    /// `0` = Life visible, `1` = Messaging visible.
    private var progress: CGFloat
    private var transitionAnimator: UIViewPropertyAnimator?
    private var pendingRoots: (life: Life, messaging: Messaging)?

    private var isMoving: Bool { isDragging || transitionAnimator != nil }

    init(
        initialTab: AppTab,
        isSwipeEnabled: Bool,
        life: Life,
        messaging: Messaging,
        onSelect: @escaping (AppTab) -> Void
    ) {
        self.displayed = initialTab
        self.progress = initialTab == .life ? 0 : 1
        self.isSwipeEnabled = isSwipeEnabled
        self.lifeController = UIHostingController(rootView: life)
        self.messagingController = UIHostingController(rootView: messaging)
        self.onSelect = onSelect
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        view.clipsToBounds = true
        updateKeyboardAvoidance()

        for child in [lifeController as UIViewController, messagingController as UIViewController] {
            addChild(child)
            child.view.autoresizingMask = []
            child.view.backgroundColor = .clear
            view.addSubview(child.view)
            child.didMove(toParent: self)
        }

        let recognizer = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        recognizer.delegate = self
        recognizer.isEnabled = isSwipeEnabled
        view.addGestureRecognizer(recognizer)
        panRecognizer = recognizer
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let bounds = view.bounds
        guard bounds.width > 0, bounds.height > 0 else { return }

        // Keep both child views at exact full `view.bounds` (with transform only for horizontal slide) so UIKit's
        // native keyboard safe area propagates identically to `UITabBarController`.
        let center = CGPoint(x: bounds.midX, y: bounds.midY)
        if lifeController.view.bounds != bounds {
            lifeController.view.bounds = bounds
        }
        if lifeController.view.center != center {
            lifeController.view.center = center
        }
        if messagingController.view.bounds != bounds {
            messagingController.view.bounds = bounds
        }
        if messagingController.view.center != center {
            messagingController.view.center = center
        }
        if !isMoving {
            progress = displayed == .life ? 0 : 1
            applyTransforms(for: progress, width: bounds.width)
        }
    }

    func update(life: Life, messaging: Messaging, isSwipeEnabled: Bool, selection: AppTab) {
        if isMoving {
            pendingRoots = (life, messaging)
        } else if displayed != selection {
            pendingRoots = nil
            lifeController.rootView = life
            messagingController.rootView = messaging
        } else {
            // Only re-diff the active tab while idle; keep the offscreen tab's latest root queued for swipe/switch.
            pendingRoots = (life, messaging)
            if displayed == .life {
                lifeController.rootView = life
            } else {
                messagingController.rootView = messaging
            }
        }
        if self.isSwipeEnabled != isSwipeEnabled {
            self.isSwipeEnabled = isSwipeEnabled
            panRecognizer?.isEnabled = isSwipeEnabled
            if !isSwipeEnabled, isMoving {
                transitionAnimator?.stopAnimation(true)
                transitionAnimator = nil
                isDragging = false
                progress = displayed == .life ? 0 : 1
                if view.bounds.width > 0 {
                    applyTransforms(for: progress, width: view.bounds.width)
                }
                flushPendingRootsIfIdle()
            }
        }
        if displayed != selection {
            animate(to: selection, velocity: 0)
        }
    }

    private func applyTransforms(for progress: CGFloat, width: CGFloat) {
        let clamped = min(max(progress, 0), 1)
        let dx = -clamped * width
        let lifeTransform = CGAffineTransform(translationX: dx, y: 0)
        if lifeController.view.transform != lifeTransform {
            lifeController.view.transform = lifeTransform
        }
        let messagingTransform = CGAffineTransform(translationX: dx + width, y: 0)
        if messagingController.view.transform != messagingTransform {
            messagingController.view.transform = messagingTransform
        }
        // Hide the fully off-screen tab from accessibility & hit-testing while idle.
        let lifeInteractive = clamped < 0.99
        if lifeController.view.isUserInteractionEnabled != lifeInteractive {
            lifeController.view.isUserInteractionEnabled = lifeInteractive
            lifeController.view.accessibilityElementsHidden = !lifeInteractive
        }
        let messagingInteractive = clamped > 0.01
        if messagingController.view.isUserInteractionEnabled != messagingInteractive {
            messagingController.view.isUserInteractionEnabled = messagingInteractive
            messagingController.view.accessibilityElementsHidden = !messagingInteractive
        }
    }

    private func flushPendingRootsIfIdle() {
        guard !isMoving, let pending = pendingRoots else { return }
        pendingRoots = nil
        lifeController.rootView = pending.life
        messagingController.rootView = pending.messaging
    }

    private func animate(to targetTab: AppTab, velocity: CGFloat) {
        displayed = targetTab
        let targetProgress: CGFloat = targetTab == .life ? 0 : 1
        let width = view.bounds.width
        guard width > 0 else {
            progress = targetProgress
            return
        }

        transitionAnimator?.stopAnimation(true)
        transitionAnimator = nil

        if UIAccessibility.isReduceMotionEnabled {
            progress = targetProgress
            applyTransforms(for: targetProgress, width: width)
            flushPendingRootsIfIdle()
            return
        }

        let distance = abs(targetProgress - progress) * width
        let initialVelocity = distance > 1 ? min(abs(velocity) / distance, 8) : 0
        let timing = UISpringTimingParameters(
            dampingRatio: 0.92, initialVelocity: CGVector(dx: initialVelocity, dy: 0)
        )
        let animator = UIViewPropertyAnimator(duration: 0.34, timingParameters: timing)
        animator.addAnimations { [weak self] in
            guard let self else { return }
            self.progress = targetProgress
            self.applyTransforms(for: targetProgress, width: width)
        }
        animator.addCompletion { [weak self] _ in
            self?.transitionAnimator = nil
            self?.flushPendingRootsIfIdle()
        }
        transitionAnimator = animator
        animator.startAnimation()
    }

    // MARK: Pan Gesture

    @objc private func handlePan(_ recognizer: UIPanGestureRecognizer) {
        let width = view.bounds.width
        guard width > 0 else { return }

        switch recognizer.state {
        case .began:
            if let animator = transitionAnimator {
                animator.stopAnimation(true)
                transitionAnimator = nil
                let currentDx =
                    lifeController.view.layer.presentation()?.affineTransform().tx ?? lifeController.view.transform.tx
                progress = min(max(-currentDx / width, 0), 1)
            }
            isDragging = true
            dragStartProgress = progress
        case .changed:
            let translationX = recognizer.translation(in: view).x
            let next = min(max(dragStartProgress - translationX / width, 0), 1)
            progress = next
            applyTransforms(for: next, width: width)
        case .ended, .cancelled, .failed:
            isDragging = false
            let velocityX = recognizer.velocity(in: view).x
            let projected = progress - (velocityX * 0.16) / width
            let targetTab: AppTab = projected >= 0.5 ? .messaging : .life
            if displayed != targetTab {
                displayed = targetTab
                onSelect(targetTab)
            }
            animate(to: targetTab, velocity: velocityX)
        default:
            break
        }
    }

    // MARK: UIGestureRecognizerDelegate

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let panRecognizer, gestureRecognizer === panRecognizer, isSwipeEnabled else { return false }
        let velocity = panRecognizer.velocity(in: view)
        // Only engage on clearly horizontal swipes.
        guard abs(velocity.x) > abs(velocity.y) * 1.15 else { return false }
        // Never fight an edge swipe past the outer boundary.
        if displayed == .life && velocity.x > 0 { return false }
        if displayed == .messaging && velocity.x < 0 { return false }
        return true
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        // Yield vertical scroll views cleanly when a horizontal tab swipe begins.
        false
    }
}
