import SwiftUI

extension View {
    /// An accessibility id for the end-to-end tests, when there is one. Never on a container: it overrides its children's.
    @ViewBuilder func identified(_ id: String?) -> some View {
        if let id { accessibilityIdentifier(id) } else { self }
    }
}
