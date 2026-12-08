import LifeConnector
import SwiftUI

/// Someone's face: their picture when Life gave one and it is on hand, else their initial. One size, a disc.
public struct Face: View {
    public let party: Party
    public var size: CGFloat = 36
    public init(party: Party, size: CGFloat = 36) { (self.party, self.size) = (party, size) }
    @Environment(PictureCache.self) private var pictures: PictureCache?

    public var body: some View {
        Group {
            if let id = party.picture?.id, let data = pictures?.shown[id], let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Text(party.name.prefix(1).uppercased()).font(.rowTitle).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Palette.tint)
            }
        }
        .frame(width: size, height: size).clipShape(.circle)
        .accessibilityLabel(party.name)
    }
}
