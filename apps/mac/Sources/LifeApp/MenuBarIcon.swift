import SwiftUI

/// Life's L in the menu bar, with the flag's dot while an integration needs him or an update is waiting.
struct MenuBarIcon: View {
    let broken: Bool
    var hasUpdate = false
    var frozen = false

    static func isMarked(broken: Bool, hasUpdate: Bool, frozen: Bool = false) -> Bool {
        broken || frozen || hasUpdate
    }

    static func accessibilityLabel(broken: Bool, hasUpdate: Bool, frozen: Bool = false) -> String {
        if frozen { return "Life isn’t responding" }
        if broken { return "Life: something needs you" }
        if hasUpdate { return "Life: update available" }
        return "Life"
    }

    var body: some View {
        Image(
            nsImage: Self.isMarked(broken: broken, hasUpdate: hasUpdate, frozen: frozen)
                ? Brand.lifeLMarked : Brand.lifeL
        )
        .accessibilityLabel(Self.accessibilityLabel(broken: broken, hasUpdate: hasUpdate, frozen: frozen))
    }
}
