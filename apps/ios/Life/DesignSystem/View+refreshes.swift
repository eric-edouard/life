import LifeUI
import SwiftUI
import UIKit

extension View {
    /// Pull to refresh: the system's gesture under Life's spinner, which shows as he pulls and turns while `action`
    /// runs. The system's own indicator is cleared for the whole app, so every page that refreshes uses this
    /// (`scripts/gates/design-system.test.ts`).
    func refreshes(_ action: @escaping @MainActor () async -> Void) -> some View {
        modifier(Refreshes(action: action))
    }
}

private struct Refreshes: ViewModifier {
    /// Clears the system's indicator, once.
    private static let clearsSystemIndicator: Void = { UIRefreshControl.appearance().tintColor = .clear }()

    let action: @MainActor () async -> Void
    @State private var pulled: CGFloat = 0
    @State private var isRefreshing = false

    init(action: @escaping @MainActor () async -> Void) {
        _ = Self.clearsSystemIndicator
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
                        Spinner()
                            .foregroundStyle(Palette.fg)
                            .padding(.top, Metrics.Spacing.m)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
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
