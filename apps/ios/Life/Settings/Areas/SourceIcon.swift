import LifeNavigation
import LifeUI
import SwiftUI

/// A source's tile: its colour and mark while Life reads it, quiet when off, faint when hidden or stopped.
struct SourceIcon: View {
    let source: DataSource
    var size = Metrics.Settings.sourceIcon

    /// Its tile's colour, for the line it sends into the map.
    static func color(_ source: DataSource) -> Color {
        source.isOn ? ProductTile.color(source.product) : Palette.line
    }

    var body: some View {
        ProductTile(product: source.product, name: source.name, size: size, isOn: source.isOn)
            .opacity(source.isOn && (source.isHidden || source.problem != nil) ? Metrics.Opacity.dim : 1)
    }
}
