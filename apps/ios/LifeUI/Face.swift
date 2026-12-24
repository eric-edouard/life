import LifeWire
import SwiftUI
import WidgetKit

/// Someone's face: their picture when Life gave one and it is on hand, else their initial in their hue, a person's round
/// and an organization's a rounded square (`outline`).
/// A picture on hand at the first draw is simply there; one that comes or changes later cross-fades from what was there.
public struct Face: View {
    public let name: String
    /// What they are, which alone shapes the face; nil: a group, or no one Life knows.
    public let kind: Party.Kind?
    /// Their picture's id, when Life gave one.
    public var pictureID: String?
    public var size: CGFloat = 36
    public var isGroup = false
    public init(party: Party, size: CGFloat = 36) {
        (name, kind, pictureID, self.size) = (party.name, party.kind, party.picture?.id, size)
    }
    /// Someone Life knows only by a name (a guessed recipient, a mail's addressee): their initial, the same look.
    /// A chat's or a member's face as Messaging names it, with its picture's id when there is one. The caller says what
    /// they are, or nil when Life doesn't know.
    public init(name: String, kind: Party.Kind?, pictureID: String? = nil, size: CGFloat = 36, isGroup: Bool = false) {
        self.isGroup = isGroup
        (self.name, self.kind, self.pictureID, self.size) = (name, kind, pictureID, size)
    }

    /// The one place that shapes a face: an organization's a rounded square, anyone else's a circle. What sits behind a
    /// face or is cut around it takes its shape here too.
    public static func outline(_ kind: Party.Kind?, size: CGFloat) -> AnyShape {
        kind == .organization
            ? AnyShape(.rect(cornerRadius: size * Metrics.organizationCorner, style: .continuous)) : AnyShape(.circle)
    }

    @Environment(\.facePictures) private var pictures
    @State private var last = LastDrawn()

    /// The picture last drawn, kept up while a changed one is on its way; a class, so noting it draws nothing again.
    private final class LastDrawn {
        var name = ""
        var id: String?
        var image: CGImage?
    }

    /// What to draw: the picture asked, else the last one of the same name until it comes.
    private var drawn: (id: String, image: CGImage)? {
        guard let id = pictureID else { return nil }
        if let image = pictures[id] { return (id, image) }
        guard last.name == name, let kept = last.id, let image = last.image else { return nil }
        return (kept, image)
    }

    public var body: some View {
        let drawn = self.drawn
        ZStack {
            if let drawn {
                Image(drawn.image, scale: 1, label: Text(name)).resizable()
                    // A tinted Home Screen would paint it over as one flat disc.
                    .widgetAccentedRenderingMode(.desaturated).scaledToFill()
                    .frame(width: size, height: size)
                    .id(drawn.id)
                    .appears(Motion.fade)
            } else {
                // No picture: the initial in the face's own hue (a brand colour exception), the same for a name
                // every time, so two faces side by side tell apart.
                // The initial grows with the face: a fixed size fills a small one and its neighbour cuts it.
                // A name with no letters (a bare number) shows a person instead.
                let hue = Self.hue(of: name)
                let initials = SaidWords.initials(name)
                Group {
                    if isGroup {
                        Glyph(.users, size: size * 0.6)
                    } else if initials.isEmpty {
                        LifeIcon("person", size: size * 0.5)
                    } else {
                        Text(initials.prefix(1)).font(.system(size: size * 0.42, weight: .semibold))
                    }
                }
                .foregroundStyle(hue)
                .frame(maxWidth: .infinity, maxHeight: .infinity).background(hue.opacity(Metrics.Opacity.wash))
                .appears(Motion.fade)
            }
        }
        .frame(width: size, height: size).clipShape(Self.outline(kind, size: size))
        .accessibilityLabel(name)
        .onChange(of: [name, drawn?.id], initial: true) {
            guard let drawn else { return }
            (last.name, last.id, last.image) = (name, drawn.id, drawn.image)
        }
    }

    /// One of the face hues for a name, the same on every launch (a sum, not Swift's seeded hash).
    static func hue(of name: String) -> Color { Palette.faceHues[hueIndex(of: name)].color }

    private static func hueIndex(of name: String) -> Int {
        name.unicodeScalars.reduce(0) { $0 + Int($1.value) } % Palette.faceHues.count
    }

    /// A hue for each of these ids, each its own while there are enough: an id keeps its hue unless one before it has it.
    public static func distinctHues(of ids: [String]) -> [String: Color] {
        let count = Palette.faceHues.count
        var taken: [String: Int] = [:]
        for id in ids where taken[id] == nil {
            let first = hueIndex(of: id)
            let free = (0..<count).lazy.map { (first + $0) % count }.first { !taken.values.contains($0) }
            taken[id] = free ?? first
        }
        return taken.mapValues { Palette.faceHues[$0].color }
    }
}
