import SwiftUI

extension View {
    /// An accessibility id for the end-to-end tests, when there is one. Never on a container: it overrides its children's.
    /// The same view with and without one: an `if` here would build it anew each time its identifier comes or goes.
    func identified(_ id: String?) -> some View {
        accessibilityIdentifier(id ?? "", isEnabled: id != nil)
    }
}
