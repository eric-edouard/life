import SwiftUI

/// Life's L in the menu bar, with the flag's dot while any integration is broken (the design's `.badge`).
struct MenuBarIcon: View {
    let broken: Bool

    var body: some View {
        Image(nsImage: broken ? Brand.lifeLMarked : Brand.lifeL)
            .accessibilityLabel(broken ? "Life: something needs you" : "Life")
    }

}
