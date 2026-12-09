import LifeConnector
import SwiftUI

/// Someone's face: their picture when Life gave one and it is on hand, else their initial in their hue. One size, a disc.
public struct Face: View {
    public let name: String
    /// Their picture's id, when Life gave one.
    public var pictureID: String?
    public var size: CGFloat = 36
    public init(party: Party, size: CGFloat = 36) {
        (name, pictureID, self.size) = (party.name, party.picture?.id, size)
    }
    /// Someone Life knows only by a name (a guessed recipient, a mail's addressee): their initial, the same look.
    /// A chat's or a member's face as Messaging names it, with its picture's id when there is one.
    public init(name: String, pictureID: String? = nil, size: CGFloat = 36) {
        (self.name, self.pictureID, self.size) = (name, pictureID, size)
    }
    @Environment(PictureCache.self) private var pictures: PictureCache?

    public var body: some View {
        Group {
            if let id = pictureID, let data = pictures?.shown[id], let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                // No picture: the initial in the face's own hue (a brand colour exception), the same for a name
                // every time, so two faces side by side tell apart.
                // The initial grows with the disc: a fixed size fills a small one and its neighbour cuts it.
                // A name with no letters (a bare number) shows a person instead.
                let hue = Self.hue(of: name)
                let initials = SaidWords.initials(name)
                Group {
                    if initials.isEmpty {
                        LifeIcon("person", size: size * 0.5)
                    } else {
                        Text(initials.prefix(1)).font(.system(size: size * 0.42, weight: .semibold))
                    }
                }
                .foregroundStyle(hue)
                .frame(maxWidth: .infinity, maxHeight: .infinity).background(hue.opacity(Metrics.Opacity.wash))
            }
        }
        .frame(width: size, height: size).clipShape(.circle)
        .accessibilityLabel(name)
    }

    /// One of the face hues for a name, the same on every launch (a sum, not Swift's seeded hash).
    static func hue(of name: String) -> Color {
        let colours = Palette.faceHues
        return colours[name.unicodeScalars.reduce(0) { $0 + Int($1.value) } % colours.count].color
    }
}
