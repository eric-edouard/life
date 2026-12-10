import SwiftUI

/// Life's mark (the design's `.mark`): its L, cream, on the brand's own 36 pt square.
struct Mark: View {
    var body: some View {
        Image(nsImage: Brand.lifeL)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: Brand.Size.markInset, height: Brand.Size.markInset)
            .foregroundStyle(Brand.fg)
            .frame(width: Brand.Size.brandMark, height: Brand.Size.brandMark)
            .background(Brand.Light.fg, in: RoundedRectangle(cornerRadius: Brand.Radius.compact))
    }
}
