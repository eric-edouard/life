import SwiftUI

/// Life's mark (the design's `.mark`): its L, in the brand's own ink on a 36 pt tile (adapts to light & dark).
struct Mark: View {
    var body: some View {
        if Brand.hasLifeL {
            Image(nsImage: Brand.lifeL)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: LifeLSize.setupMark, height: LifeLSize.setupMark)
                .foregroundStyle(Brand.fg)
                .frame(width: Brand.Size.brandMark, height: Brand.Size.brandMark)
                .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.Radius.compact))
                .accessibilityHidden(true)
        }
    }
}
