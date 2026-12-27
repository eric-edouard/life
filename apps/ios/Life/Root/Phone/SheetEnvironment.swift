import Library
import LifeUI
import LifeWire
import SwiftUI

/// iPhone no-op: SwiftUI propagates environment values into sheets directly on iOS.
struct ModalSheetEnvironment: DynamicProperty {
    @ViewBuilder
    func apply<V: View>(
        to content: V, life: LifeStore, door: OutsideThreadDoor, pageZoom: Namespace.ID?
    ) -> some View {
        content
    }
}

extension View {
    /// iPhone no-op: modifier order and view tree stay identical to pre-Catalyst iOS.
    @ViewBuilder
    func catalystModalEnvironment(
        designCatalog: DesignCatalog,
        draftFileOpening: DraftFileOpening,
        pageZoom: Namespace.ID
    ) -> some View {
        self
    }
}
