import SwiftUI

/// The picture of "Find anything you saw": a page is on his screen, Life takes its words and lets the picture go, and days
/// later a question gets its answer. Plays once; under Reduce Motion it stands at its end. Windows' twin is `.found` in
/// `setup.css`.
struct FindScene: View {
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.colorScheme) private var colorScheme
    @State private var isRead = false

    private enum Look {
        static let page: CGFloat = 220, talk: CGFloat = 236, picture: CGFloat = 84
        static let light: CGFloat = 7
        static let gone = 0.14, lift = 0.05
        static let read = 0.7, fade = 1.3, ask = 1.9, answer = 2.7
    }

    var body: some View {
        HStack(spacing: Brand.Spacing.xl) {
            page
            talk
        }
        .scenePlate()
        .onAppear { isRead = true }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
        .accessibilityLabel(
            "A page is on the computer’s screen. Life keeps its words and lets the picture go. Days later a question about it gets its answer."
        )
    }

    private var page: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
            HStack(spacing: Brand.Spacing.xs) {
                ForEach(0..<3, id: \.self) { _ in
                    Circle().fill(Brand.tint).frame(width: Look.light, height: Look.light)
                }
            }
            Cabin()
                .frame(height: Look.picture)
                .clipShape(RoundedRectangle(cornerRadius: Brand.Spacing.s))
                .opacity(isRead ? Look.gone : Brand.Opacity.opaque)
                .animation(at(Look.fade), value: isRead)
            VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                words("Alder cabin", Brand.TextSize.body, .semibold, Look.read)
                words("By the lake, 140 a night", Brand.TextSize.heading, .regular, Look.read + Look.fade / 4)
            }
        }
        .padding(Brand.Spacing.m)
        .frame(width: Look.page)
        // A sheet on the tile. In the dark, paper is nearly the tile's own colour: a little cream sets it apart.
        .background(
            colorScheme == .dark ? Brand.fg.opacity(Look.lift) : Brand.paper,
            in: RoundedRectangle(cornerRadius: Brand.control))
    }

    /// A line Life reads: its highlight runs along it.
    private func words(_ said: String, _ size: CGFloat, _ weight: Font.Weight, _ delay: Double) -> some View {
        Text(said).font(Brand.system(size: size, weight: weight)).fixedSize()
            .padding(.horizontal, Brand.Spacing.xs)
            .background(alignment: .leading) {
                RoundedRectangle(cornerRadius: Brand.Spacing.xs).fill(Brand.glass)
                    .scaleEffect(x: isRead ? 1 : 0, anchor: .leading)
                    .animation(at(delay), value: isRead)
            }
    }

    private var talk: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.m) {
            Text("Which cabin did I like on Tuesday?")
                .padding(.vertical, Brand.Spacing.s)
                .padding(.horizontal, Brand.Spacing.m)
                .background(Brand.tint, in: RoundedRectangle(cornerRadius: Brand.Spacing.l))
                .frame(maxWidth: .infinity, alignment: .trailing)
                .modifier(Rises(isUp: isRead, animation: at(Look.ask)))
            VStack(alignment: .leading, spacing: Brand.Spacing.tight) {
                Text("Alder cabin, by the lake. 140 a night.")
                Text("Seen on this Mac, Tuesday at 10:40")
                    .font(Brand.system(size: Brand.FontSize.caption)).foregroundStyle(Brand.muted)
            }
            .modifier(Rises(isUp: isRead, animation: at(Look.answer)))
        }
        .font(Brand.system(size: Brand.TextSize.line))
        .fixedSize(horizontal: false, vertical: true)
        .frame(width: Look.talk)
    }

    private func at(_ delay: Double) -> Animation? { still ? nil : Brand.Motion.standard.delay(delay) }
}

/// The picture of "Remember your calls": what each side says, written down. A side Life can't hear stays blank.
struct CallScene: View {
    /// Whether Life hears his own side.
    let isMineHeard: Bool
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var isShown = false

    private enum Look {
        static let width: CGFloat = 380, blank: CGFloat = 190
        static let first = 0.4, second = 1.2
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.section) {
            side("M", "Mia", "The plumber comes Thursday at nine.", Brand.faceAmber, isHeard: true, Look.first)
            side("Y", "You", "I’ll leave the key next door.", Brand.faceSky, isHeard: isMineHeard, Look.second)
        }
        .frame(width: Look.width, alignment: .leading)
        .scenePlate()
        .onAppear { isShown = true }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
        .accessibilityLabel(
            isMineHeard
                ? "What two people say in a call, written down." : "Only the other side of a call, written down.")
    }

    private func side(
        _ initial: String, _ name: String, _ said: String, _ face: Color, isHeard: Bool, _ delay: Double
    ) -> some View {
        HStack(spacing: Brand.Spacing.m) {
            Text(initial)
                .font(Brand.system(size: Brand.TextSize.title, weight: .semibold))
                .foregroundStyle(isHeard ? Brand.bg : Brand.muted)
                .frame(width: Brand.Size.tapTarget, height: Brand.Size.tapTarget)
                .background(isHeard ? face : Brand.tint, in: Circle())
            VStack(alignment: .leading, spacing: Brand.Spacing.tight) {
                Text(name).font(Brand.system(size: Brand.FontSize.caption)).foregroundStyle(Brand.muted)
                if isHeard {
                    Text(said).font(Brand.system(size: Brand.FontSize.largeBody))
                } else {
                    Brand.pill.fill(Brand.tint).frame(width: Look.blank, height: Brand.Spacing.row)
                }
            }
        }
        .modifier(Rises(isUp: isShown, animation: still ? nil : Brand.Motion.standard.delay(delay)))
    }
}

extension View {
    /// A picture's place on its page: drawn at its own size, shown large, since each use is told by its picture first.
    func scenePlate() -> some View {
        GeometryReader { space in
            frame(width: space.size.width / ScenePlate.scale, height: ScenePlate.height / ScenePlate.scale)
                .scaleEffect(ScenePlate.scale)
                .frame(width: space.size.width, height: ScenePlate.height)
        }
        .frame(height: ScenePlate.height)
        .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.block))
        .clipShape(RoundedRectangle(cornerRadius: Brand.block))
    }
}

private enum ScenePlate {
    static let scale: CGFloat = 1.3
    static let height: CGFloat = 216 * scale
}

/// A part of a picture that comes up in its turn.
private struct Rises: ViewModifier {
    let isUp: Bool
    let animation: Animation?

    func body(content: Content) -> some View {
        content
            .opacity(isUp ? Brand.Opacity.opaque : Brand.Opacity.hidden)
            .offset(y: isUp ? Brand.Size.none : Brand.Size.revealOffset)
            .animation(animation, value: isUp)
    }
}

/// The page's photo, drawn: a cabin by a lake, on a 212 by 118 sheet.
private struct Cabin: View {
    private static let sheet = CGSize(width: 212, height: 118)
    private static let shapes: [(points: [CGPoint], colour: Color)] = [
        ([(0, 74), (48, 34), (92, 68), (132, 22), (212, 74), (212, 118), (0, 118)], Brand.faceSage),
        ([(0, 88), (212, 88), (212, 118), (0, 118)], Brand.faceSky),
        ([(84, 58), (130, 58), (130, 90), (84, 90)], Brand.faceSand),
        ([(78, 60), (107, 36), (136, 60)], Brand.faceRose),
        ([(101, 68), (113, 68), (113, 90), (101, 90)], Brand.paper),
    ].map { ($0.0.map { CGPoint(x: $0.0, y: $0.1) }, $0.1) }

    var body: some View {
        Canvas { canvas, size in
            let scale = max(size.width / Self.sheet.width, size.height / Self.sheet.height)
            canvas.translateBy(
                x: (size.width - Self.sheet.width * scale) / 2, y: (size.height - Self.sheet.height * scale) / 2)
            canvas.scaleBy(x: scale, y: scale)
            for (points, colour) in Self.shapes {
                var path = Path()
                path.addLines(points)
                canvas.fill(path, with: .color(colour))
            }
        }
        .background(Brand.faceSky.opacity(Brand.Opacity.running))
    }
}
