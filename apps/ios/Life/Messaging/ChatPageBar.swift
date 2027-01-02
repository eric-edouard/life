import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A chat page's own header, over its scroll: Back, who it is with, then each of its networks' own app, several in one
/// glass. Part of the page, not of the system's bar: it slides and zooms away with the page, and its glass is the
/// composer's (the owner, 25 Dec 2026).
struct ChatPageBar: ViewModifier {
    let head: ChatPageHead
    var zoomFrom: String?
    @Environment(\.dismiss) private var dismiss
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.phoneLayout) private var phoneLayout
    @Environment(\.nativeTopBarCenterY) private var nativeTopBarCenterY
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled

    /// Unfolded Duo portrait: no vertical rail, regular width. The system's `UINavigationBar` centers its buttons
    /// vertically with the top-right status pill inside `window.safeAreaInsets.top`; match that exact `midY`.
    private var isDuoPortrait: Bool { phoneLayout == .openUpright }
    private var isDesktop: Bool { phoneLayout == .desktop }

    private var windowTopInset: CGFloat {
        UIApplication.shared.connectedScenes
            .compactMap { ($0 as? UIWindowScene)?.keyWindow }
            .first?.safeAreaInsets.top ?? 0
    }

    private var duoPortraitTopPadding: CGFloat {
        let windowTop = windowTopInset
        guard windowTop > 0 else { return Metrics.Spacing.s }
        return max(0, (nativeTopBarCenterY ?? (windowTop * 0.55)) - Metrics.tapTarget / 2)
    }

    /// The networks whose app is on the phone; one whose link isn't read yet keeps its place.
    private var opens: [ChatNetworkOpen] {
        head.opens.filter { one in
            one.open?.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) }) ?? true
        }
    }

    private var headerRow: some View {
        HStack(spacing: Metrics.Spacing.s) {
            InlineBackButton {
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                dismiss()
            }
            head.pageZoomSource(zoomFrom)
            if isDuoPortrait {
                if !opens.isEmpty { ChatOpenButtons(opens: opens) }
                Spacer(minLength: Metrics.Spacing.zero)
            } else {
                Spacer(minLength: Metrics.Spacing.zero)
                if !opens.isEmpty { ChatOpenButtons(opens: opens) }
            }
        }
        .padding(.leading, Metrics.Spacing.l)
        .padding(.trailing, isDuoPortrait ? 160 : Metrics.Spacing.l)
        .padding(.bottom, Metrics.Spacing.s)
    }

    func body(content: Content) -> some View {
        content
            // The Duo's rail is the system's, and holds its Back.
            .customHeaderBackNavigation {
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                if isDesktop {
                    EmptyView()
                } else if isDuoPortrait {
                    // Reserve only the portion extending below the top safe area; the interactive header itself is
                    // hosted in `.overlay(alignment: .top)` with `.ignoresSafeArea(.container, edges: .top)` so its
                    // buttons stay 100% inside hit-test bounds instead of clipped above `.safeAreaBar` by negative padding.
                    let overflow = max(
                        0, duoPortraitTopPadding + Metrics.tapTarget + Metrics.Spacing.s - windowTopInset)
                    Color.clear
                        .frame(maxWidth: .infinity)
                        .frame(height: max(overflow, Metrics.Spacing.s))
                        .allowsHitTesting(false)
                } else {
                    headerRow
                }
            }
            .safeAreaInset(edge: .top, spacing: Metrics.Spacing.zero) {
                if isDesktop {
                    headerRow
                }
            }
            .overlay(alignment: .top) {
                if isDuoPortrait {
                    headerRow
                        .padding(.top, duoPortraitTopPadding)
                        .ignoresSafeArea(.container, edges: .top)
                }
            }
    }
}

/// His apps with them, side by side in one glass: close together, so the name has the room.
private struct ChatOpenButtons: View {
    let opens: [ChatNetworkOpen]

    /// One alone is a round button; several share a capsule.
    private static func width(of count: Int) -> CGFloat {
        count == 1 ? Metrics.tapTarget : CGFloat(count) * each + 2 * end
    }
    private static let each: CGFloat = 38
    private static let end = Metrics.Spacing.xs

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            ForEach(opens) { one in
                ChatOpenButton(network: one.network, open: one.open).frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, opens.count == 1 ? 0 : Self.end)
        .frame(width: Self.width(of: opens.count), height: Metrics.tapTarget)
        .glassEffect(.bar.interactive(), in: .capsule)
    }
}

/// One network's mark in the bar, alone (the owner, 23 Dec 2026: no arrow): its own chat, in its own app.
private struct ChatOpenButton: View {
    let network: String
    /// Nil until the page is read: in its place, not pressable yet.
    let open: ChatOpen?
    @Environment(Toasts.self) private var toasts: Toasts?

    var body: some View {
        Button {
            if let open { ChatOpenLink.follow(open, toasts: toasts) }
        } label: {
            NetworkMark(network: network, size: kOpenMark)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(open == nil)
        .accessibilityLabel(open?.label ?? "Open in \(NetworkName.name(network))")
        .accessibilityHint("Opens another app")
    }
}

private let kOpenMark: CGFloat = 22

extension EnvironmentValues {
    /// The native `UINavigationBar` button vertical center measured from `PhoneControls`, so `ChatPageBar` matches
    /// the exact native top-bar vertical alignment on unfolded Duo portrait.
    @Entry var nativeTopBarCenterY: CGFloat? = nil
}
