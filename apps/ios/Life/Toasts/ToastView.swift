import Glance
import LifeNavigation
import LifeUI
import SwiftUI

/// One toast: a capsule of the bars' clear glass. A tap opens its second line; a swipe up or sideways puts it away; news
/// goes by itself, its time stopped while he holds it or reads its second line.
struct ToastView: View {
    let entry: Toasts.Stack.Entry

    @Environment(Toasts.self) private var toasts
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isOpen = false
    @State private var offset = CGSize.zero
    /// Ends with the touch, however it ends: the system may take a gesture away without ending it.
    @GestureState private var isHeld = false
    @ScaledMetric private var markSize: CGFloat = 13

    private struct Time: Equatable {
        let posting: Int
        let isStopped: Bool
    }

    private static let detailRoom: CGFloat = 150
    private var toast: Toast { entry.content }

    var body: some View {
        words
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.xs)
            .frame(minHeight: Metrics.toast)
            // A capsule on one line; its corners stay as it opens to more lines.
            .glassEffect(.bar.interactive(), in: .rect(cornerRadius: Metrics.toast / 2))
            // Formed in place: the morph out of a neighbour (the default) starts a narrow capsule off to one side.
            .glassEffectTransition(.materialize)
            // Smaller than a finger: touched a little around it too.
            .contentShape(Rectangle().inset(by: (Metrics.toast - Metrics.tapTarget) / 2))
            .onTapGesture { toggle() }
            .simultaneousGesture(swipe)
            .offset(offset)
            .padding(.horizontal, Metrics.gutter)
            .onChange(of: isHeld) { if !isHeld { settle() } }
            .task(id: Time(posting: entry.posting, isStopped: isHeld || isOpen)) { await leaveInTime() }
            .accessibilityElement(children: toast.action == nil ? .ignore : .contain)
            .accessibilityAddTraits(toast.more == nil ? [] : .isButton)
            .accessibilityLabel(toast.spoken)
            .accessibilityValue(toast.more ?? "")
            .accessibilityIdentifier(toast.accessibilityID)
            .accessibilityAction { toggle() }
            .accessibilityAction(named: "Dismiss") {
                toast.onDismiss?.run()
                toasts.dismiss(entry.subject)
            }
            .modifier(
                DismissAllTransientAction(isShown: entry.isTransient && toasts.stack.transientCount > 1) {
                    toasts.dismissAllTransient()
                }
            )
            .onChange(of: toast.title) { isOpen = false }
    }

    private var words: some View {
        VStack(spacing: Metrics.Spacing.optical) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Metrics.Spacing.s) {
                    mark
                    title
                    detail
                    actionButton
                }
                .fixedSize()
                HStack(spacing: Metrics.Spacing.s) {
                    mark
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        title
                        detail
                    }
                    actionButton
                }
            }
            // New words come in focus as the old go out of it, in the same capsule.
            .id(toast.title)
            .transition(.blurReplace)
            if isOpen, let more = toast.more {
                Text(more).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                    .transition(.blurReplace)
            }
        }
    }

    @ViewBuilder private var mark: some View {
        if let heyLife = toast.heyLife {
            HeyLifeMark(heyLife, size: markSize)
        } else {
            Glyph(toast.mark, size: markSize)
                .foregroundStyle(toast.isDone ? Palette.ok : (toast.isProblem ? Palette.flag : Palette.muted))
        }
    }

    /// A "Hey Life" ask's reason reads at reading weight, two lines at most, as its bubble says it.
    private var isReason: Bool { toast.heyLife?.glyph == .ended }

    private var title: some View {
        Text(toast.title).font(isReason ? .line : .heading).foregroundStyle(Palette.fg)
            .lineLimit(isReason ? 2 : nil)
    }

    @ViewBuilder private var detail: some View {
        if let detail = toast.detail {
            // One line, cut where it is long: the steps of a run change inside it, never the toast's shape.
            Text(detail).font(.meta).foregroundStyle(Palette.muted).accessibleLineLimit().contentTransition(.opacity)
                .frame(maxWidth: Self.detailRoom, alignment: .leading).fixedSize(horizontal: true, vertical: false)
        }
    }

    @ViewBuilder private var actionButton: some View {
        if let action = toast.action, toast.isActionPill {
            ActionPill(title: action.label, isFilled: false) {
                toasts.dismiss(entry.subject)
                action.run()
            }
        } else if let action = toast.action {
            Button(action.label) {
                toasts.dismiss(entry.subject)
                action.run()
            }
            .font(.heading)
            .foregroundStyle(Palette.ai)
            .buttonStyle(.plain)
            .padding(.leading, Metrics.Spacing.xs)
        }
    }

    /// From the first touch, so a finger resting on a toast holds it too.
    private var swipe: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .updating($isHeld) { _, isHeld, _ in isHeld = true }
            .onChanged { offset = ToastSwipe.offset(of: $0.translation) }
            .onEnded { letGo($0) }
    }

    private func letGo(_ drag: DragGesture.Value) {
        let end = ToastSwipe.exit(to: drag.predictedEndTranslation, isTransient: entry.isTransient)
        // Under Reduce Motion it fades where it was let go.
        if end == nil || !reduceMotion {
            let speed = ToastSwipe.speed(of: drag.velocity, from: offset, to: end ?? .zero)
            Motion.animate(Motion.toastLetGo(speed: speed)) { offset = end ?? .zero }
        }
        if let end {
            if entry.isTransient, ToastSwipe.isUp(end) {
                toasts.dismissAllTransient()
            } else {
                toast.onDismiss?.run()
                toasts.dismiss(entry.subject)
            }
        }
    }

    private func settle() {
        if toasts.stack.holds(entry.subject), offset != .zero {
            Motion.animate(Motion.toastLetGo(speed: 0)) { offset = .zero }
        }
    }

    private func toggle() {
        guard toast.more != nil else { return }
        Motion.animate(Motion.toast) { isOpen.toggle() }
    }

    /// News goes once its time is up, the time starting over when it is posted again, held or opened.
    private func leaveInTime() async {
        guard case .seconds(let seconds) = entry.stay, !isHeld, !isOpen else { return }
        do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
        toasts.expire(entry)
    }
}

private struct DismissAllTransientAction: ViewModifier {
    let isShown: Bool
    let dismissAll: () -> Void

    func body(content: Content) -> some View {
        if isShown {
            content.accessibilityAction(named: "Dismiss all notices", dismissAll)
        } else {
            content
        }
    }
}
