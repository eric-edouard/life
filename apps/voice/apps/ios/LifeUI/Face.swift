import LifeConnector
import SwiftUI

/// Someone's face: their picture when Life gave one and it is on hand, else their initial in their hue. One size, a disc.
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
                // No picture: the initial in the face's own hue (a brand colour exception), the same for a name
                // every time, so two faces side by side tell apart.
                let hue = Self.hue(of: party.name)
                Text(party.name.prefix(1).uppercased()).font(.rowTitle).foregroundStyle(hue)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(hue.opacity(Metrics.Opacity.wash))
            }
        }
        .frame(width: size, height: size).clipShape(.circle)
        .accessibilityLabel(party.name)
    }

    /// One of the aura's colours for a name, the same on every launch (a sum, not Swift's seeded hash).
    static func hue(of name: String) -> Color {
        let colours = Palette.auraColours
        return colours[name.unicodeScalars.reduce(0) { $0 + Int($1.value) } % colours.count].color
    }
}
