import Glance
import SwiftUI

/// Root navigation stack for the Apple Watch app, owning the pushed card path.
internal struct WatchRouter<Content: View>: View {
    @Binding var path: [WatchCard]
    @ViewBuilder var content: () -> Content

    var body: some View {
        NavigationStack(path: $path) {
            content()
                .containerBackground(Palette.bg.gradient, for: .navigation)
                .navigationDestination(for: WatchCard.self) { card in
                    WatchCardDetailView(card: card)
                        .containerBackground(Palette.bg.gradient, for: .navigation)
                }
        }
    }
}
