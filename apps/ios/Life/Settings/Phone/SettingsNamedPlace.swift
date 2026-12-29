import LifeNavigation
import SwiftUI

// On iPhone and iPhone Duo each area keeps the row to its named place, its "Changed by you" row and every tile.

func namedPlaceRow<Content: View>(@ViewBuilder _ row: () -> Content) -> Content { row() }

func changedByYouRow<Content: View>(@ViewBuilder _ row: () -> Content) -> Content { row() }

func developerTile<Content: View>(@ViewBuilder _ tile: () -> Content) -> Content { tile() }

func unlockFromPhoneControl<Content: View>(@ViewBuilder _ control: () -> Content) -> Content { control() }

/// The named place is a page of its own here.
func namedPlaceBelow(_: SettingsArea) -> EmptyView { EmptyView() }

/// How a named place's tiles stand: two across, the last one alone as wide as both.
struct PlaceTileFit: DynamicProperty {
    nonisolated static func placeWords(_ words: LayoutSubview, in bounds: CGRect, proposal: ProposedViewSize) {
        words.place(at: CGPoint(x: bounds.minX, y: bounds.maxY), anchor: .bottomLeading, proposal: proposal)
    }

    func across(of _: Int, spacing _: CGFloat, isAccessibilitySize: Bool) -> Int { isAccessibilitySize ? 1 : 2 }
    func isStacked(isAccessibilitySize: Bool) -> Bool { isAccessibilitySize }
    func filler(_: Int) -> EmptyView { EmptyView() }
}

extension ComputerStill {
    var body: some View { phonePicture }
}
