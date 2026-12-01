import LifeConnector
import SwiftUI

/// A place as a wide tile: its name, its address, "Maps" on the right; a tap opens Maps. What it looks like is the
/// catalog's `place` component (`DesignSystem/Blocks/`); this view names it and hands it the block's data.
struct PlaceBlock: View {
    let name: String
    let address: String
    /// The action the component's data offers (`open_maps`), which only the thread's block can carry out.
    var tap: (CatalogAction) -> Void = { _ in }

    var body: some View {
        CatalogComponent(name: "place", data: ["address": address, "name": name], tap: tap)
    }
}
