import SwiftUI

/// Life's mark (the design's `.mark`): its L, cream, on the brand's own 36 pt square.
struct Mark: View {
    var body: some View {
        Image(nsImage: Brand.lifeL)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: Brand.Size.s22, height: Brand.Size.s22)
            .foregroundStyle(Brand.fg)
            .frame(width: Brand.Size.s36, height: Brand.Size.s36)
            .background(Brand.Light.fg, in: RoundedRectangle(cornerRadius: Brand.Radius.s9))
    }
}
