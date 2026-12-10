import LifeUI
import SwiftUI

/// A row's quiet button: 44 high, 84 wide at least.
struct RowButton: View {
    let title: String
    var isBusy = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title).padding(.horizontal, Metrics.Spacing.l).frame(minWidth: Metrics.Tile.light)
        }
        .buttonStyle(.pill(.quiet, size: .compact, isBusy: isBusy)).fixedSize()
    }
}
