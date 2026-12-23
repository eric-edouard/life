import LifeUI
import SwiftUI

/// The one first load: Life's spinner, centred on the screen (over the bars and the composer, so it stays put when one
/// appears; above the keyboard), once 0.3 s passed with nothing to show (a faster read shows none). Only for a load that
/// runs or is about to: one that can't draws its notice (`PageLoadNotice`). What follows fades or rises in once it left
/// (`Motion.follows`, `arrivesAfterLoading`); nothing ever draws made-up content in its place.
struct PageLoading: View {
    /// How long a wait stays unseen: a faster read shows no spinner.
    static let wait: TimeInterval = 0.3

    /// Since when he waits: a page that takes over from another loading one passes that one's start, so the spinner
    /// neither blinks nor waits twice.
    var since: Date?

    var body: some View {
        Spinner()
            .foregroundStyle(Palette.fg)
            .fadesIn(after: Self.wait - (since.map { Date.now.timeIntervalSince($0) } ?? 0))
            // `AID.pageLoading`, spelled here: a shared view names no feature's type.
            .accessibilityIdentifier("page.loading")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .ignoresSafeArea(.container, edges: .vertical)
            .transition(Motion.replaces)
    }
}

extension View {
    /// A scroll or a list whose first read may still run: hidden under the spinner while it does, then faded in after
    /// it left. Content there from the first frame draws at once.
    func pageLoading(_ isLoading: Bool, since: Date? = nil) -> some View {
        animation(isLoading ? nil : Motion.follows) { $0.opacity(isLoading ? 0 : 1) }
            .overlay { if isLoading { PageLoading(since: since) } }
    }

    /// The `n`th section of a `PageShell` page, from 1: once the spinner left it rises after the one before; there from
    /// the first frame when the page never had to load, or (nil) when it was known all along.
    func arrivesAfterLoading(_ n: Int?) -> some View { modifier(ArrivesAfterLoading(order: n)) }
}

private struct ArrivesAfterLoading: ViewModifier {
    let order: Int?
    @Environment(\.didPageLoad) private var didPageLoad

    func body(content: Content) -> some View { content.arrives(after: didPageLoad ? order : nil) }
}

extension EnvironmentValues {
    /// Whether this page had to load before it drew its content (`PageShell`'s `isLoading`).
    @Entry var didPageLoad = false
}
