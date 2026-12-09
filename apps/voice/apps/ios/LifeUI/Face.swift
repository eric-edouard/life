import LifeConnector
import SwiftUI

/// Someone's face: their picture when Life gave one and it is on hand, else their initial. One size, a disc.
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
                // No picture: the initial, growing with the disc (a fixed size fills a small one and its neighbour cuts it).
                Text(SaidWords.initials(name).prefix(1)).font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Palette.tint)
            }
        }
        .frame(width: size, height: size).clipShape(.circle)
        .accessibilityLabel(name)
    }
}
