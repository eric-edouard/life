import LifeUI
import SwiftUI

/// One action control for setup rows and full-width steps, using the canonical pill's sizing and colors.
struct ActionPill: View {
    var isCompact = true
    let title: String
    var isFilled = true
    var isBusy = false
    var loadingTitle = "Working…"
    var approvedTitle = GlanceCopy.allowed
    var state: ActionPillState?
    var allowTapWhenApproved = false
    let action: () -> Void

    private var phase: ActionPillState { state ?? (isBusy ? .loading : .idle) }

    var body: some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.s) {
                if phase == .loading { Spinner(size: .small) }
                if phase == .approved { Glyph(.tick, size: Metrics.Spacing.m) }
                if !isCompact || phase == .idle {
                    Text(phase == .idle ? title : phase == .loading ? loadingTitle : approvedTitle)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .buttonStyle(
            .pill(
                phase == .approved ? .done : isFilled ? .filled : .quiet,
                size: isCompact ? .compact : .large, isCompactWidth: isCompact)
        )
        .allowsHitTesting(phase == .idle || (allowTapWhenApproved && phase == .approved))
        .motion(
            phase == .approved ? Motion.pillApproved : phase == .loading ? Motion.pillLoading : Motion.pillIdle,
            value: phase
        )
        .haptic(.impact(weight: .light), trigger: phase) { _, new in new == .loading }
        .haptic(.success, trigger: phase) { _, new in new == .approved }
    }
}

/// Lifecycle state of an interactive action pill:
/// - `idle`: standard label pill (primary filled or quiet tint)
/// - `loading`: color shifts into Life working blue, width contracts slightly, spinner appears
/// - `approved`: only after user approval — scales down horizontally into a green checkmark circle
enum ActionPillState: Equatable { case idle, loading, approved }
