import LifeNavigation
import LifeSettingsMeta
import LifeUI
import SwiftUI

extension EnvironmentValues {
    /// True while a modal sheet covers `ToastHost` so covered notices do not start or continue expiry tasks.
    @Entry var isToastHostCovered = false
    /// Leading inset of the Mac sidebar so `ToastHost` centres notices over the content area rather than the whole window.
    @Entry var toastLeadingInset: CGFloat = 0
}

/// Leading inset of the Mac sidebar so `ToastHost` centres notices over the content area rather than the whole window.
enum ToastLeadingInsetKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        let next = nextValue()
        if next > 0 { value = next }
    }
}

/// Where every toast shows: floating at the top of the app, just under the header of the page in front, whatever its
/// height (`toastsUnderHeader`; never over Back, a chat's name or a bar's buttons), newest first, each its own glass capsule. A pure overlay: it pushes no content and masks nothing, and a
/// touch beside a toast reaches the page. `RootView` places it, alone; a sheet covers it.
struct ToastHost: View {
    var setupLine: SetupLine? = nil
    @Environment(\.isToastHostCovered) private var isCovered
    @Environment(\.toastLeadingInset) private var leadingInset
    @Environment(Toasts.self) private var toasts
    /// Where the app's safe area begins, from the top of the screen.
    @State private var top: CGFloat = 0

    private var header: CGFloat {
        toasts.headerFoot.map { max($0 - top, 0) + Metrics.Spacing.xs } ?? Metrics.tapTarget + Metrics.Spacing.s
    }

    var body: some View {
        // One container, so the capsules bend the same light; its spacing is their gap, so at rest none pulls another.
        GlassEffectContainer(spacing: Metrics.Spacing.s) {
            VStack(alignment: .center, spacing: Metrics.Spacing.s) {
                // A covered host must not start or continue a notice’s expiry task.
                ForEach(isCovered ? [] : toasts.stack.shown) { entry in
                    ToastView(entry: entry).appears(AnyTransition(GlassTravel(edge: .top)))
                }
                if let setupLine {
                    SetupLineView(shown: setupLine)
                        .padding(.horizontal, Metrics.Spacing.l)
                }
            }
            .frame(maxWidth: .infinity)
        }
        .padding(.leading, leadingInset)
        .padding(.top, header)
        .onGeometryChange(for: CGFloat.self) {
            $0.frame(in: .global).minY
        } action: {
            top = $0
        }
        // Each toast is felt and, with VoiceOver, heard as it lands.
        .haptic(trigger: toasts.arrival) { _, arrival in
            arrival?.toast.isDone == true ? .success : .impact(weight: .light)
        }
        .onChange(of: toasts.arrival) { _, arrival in
            if let arrival { AccessibilityNotification.Announcement(arrival.toast.spoken).post() }
        }
    }
}
