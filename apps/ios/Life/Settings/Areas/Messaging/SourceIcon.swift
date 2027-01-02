import LifeSettingsMeta
import LifeNavigation
import LifeUI
import SwiftUI

/// A source's tile: its mark in its own colour while Life reads it, grey when off, dimmed with a closed eye when hidden.
struct SourceIcon: View {
    let source: DataSource
    var size = Metrics.Settings.sourceIcon

    var body: some View {
        ProductTile(
            product: source.product, name: source.name, size: size, isOn: source.isOn, isHidden: source.isHidden,
            appearance: source.appearance)
    }
}
