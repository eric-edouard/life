import LifeUI
import SwiftUI
import UIKit

extension View {
    /// Pull to refresh: the system's gesture under Life's spinner, which shows as he pulls and turns while `action`
    /// runs. The system's own indicator is cleared for the whole app, so every page that refreshes uses this
    /// (`scripts/gates/design-system.test.ts`).
    /// `underLargeTitle`: the pull opens its room over the page's big title, not under the bar.
    func refreshes(
        underLargeTitle: Bool = false, _ action: @escaping @MainActor () async -> Void
    ) -> some View {
        modifier(Refreshes(underLargeTitle: underLargeTitle, action: action))
    }
}

private struct Refreshes: ViewModifier {
    /// Clears the system's indicator, once.
    private static let clearsSystemIndicator: Void = { UIRefreshControl.appearance().tintColor = .clear }()

    /// The status bar's height: where the room over a big title starts.
    private static var statusBar: CGFloat {
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        return window?.safeAreaInsets.top ?? 0
    }

    let underLargeTitle: Bool
    let action: @MainActor () async -> Void
    @State private var pulled: CGFloat = 0
    @State private var isRefreshing = false

    init(underLargeTitle: Bool, action: @escaping @MainActor () async -> Void) {
        _ = Self.clearsSystemIndicator
        self.underLargeTitle = underLargeTitle
        self.action = action
    }

    func body(content: Content) -> some View {
        content
            .refreshable {
                isRefreshing = true
                await action()
                isRefreshing = false
            }
            .onScrollGeometryChange(for: CGFloat.self) {
                min(max(-($0.contentOffset.y + $0.contentInsets.top) / Metrics.tapTarget, 0), 1)
            } action: { _, pulled in
                self.pulled = pulled
            }
            .overlay {
                ZStack {
                    // Only while he pulls or it runs: an idle page turns nothing.
                    if isRefreshing || pulled > 0 {
                        GeometryReader { room in
                            Spinner()
                                .foregroundStyle(Palette.fg)
                                .frame(maxWidth: .infinity)
                                .padding(.top, Metrics.Spacing.m)
                                .offset(y: underLargeTitle ? Self.statusBar - room.safeAreaInsets.top : 0)
                        }
                        .opacity(isRefreshing ? 1 : pulled)
                        .accessibilityHidden(!isRefreshing)
                        .allowsHitTesting(false)
                        .transition(.opacity)
                    }
                }
                // The spinner alone, never the page: a list whose frame animates while its safe area changes at once no
                // longer reaches the screen's edges, and the system squeezes it under its bars until it lands.
                .motion(Motion.standard, value: isRefreshing)
            }
    }
}
