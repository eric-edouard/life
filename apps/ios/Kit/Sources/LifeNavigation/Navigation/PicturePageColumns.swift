import CoreGraphics

/// Where a Settings picture page puts its parts with the Duo open on its side: the title over the picture at the left,
/// the choices at the right, both around one middle so neither column ends in an empty half.
public enum PicturePageColumns {
    /// The picture's column takes what the choices don't need: they keep `choicesMin`, a narrow phone's width, up to half.
    public static func widths(in width: CGFloat, gap: CGFloat, choicesMin: CGFloat) -> (
        picture: CGFloat, choices: CGFloat
    ) {
        let room: CGFloat = max(0, width - gap)
        let choices: CGFloat = min(room / 2, max(choicesMin, room * 0.45))
        return (room - choices, choices)
    }

    /// The height a picture may grow to under the title.
    public static func pictureRoom(under header: CGFloat, in height: CGFloat) -> CGFloat { max(0, height - header) }

    public struct Tops: Equatable, Sendable {
        public let picture: CGFloat
        public let choices: CGFloat
        /// The whole page's height: the screen's, or more when a column needs to scroll.
        public let height: CGFloat
    }

    /// `header` counts the gap under the title; `height` is what the screen shows at once, above the ask field.
    public static func tops(header: CGFloat, picture: CGFloat, choices: CGFloat, in height: CGFloat) -> Tops {
        let middle: CGFloat = header + pictureRoom(under: header, in: height) / 2
        let pictureTop: CGFloat = max(header, middle - picture / 2)
        let lowestChoices: CGFloat = max(0, height - choices)
        let choicesTop: CGFloat = min(lowestChoices, max(0, middle - choices / 2))
        return Tops(
            picture: pictureTop, choices: choicesTop,
            height: max(height, pictureTop + picture, choicesTop + choices))
    }
}
