import CoreGraphics

/// Where a Settings page puts its parts with the Duo open on its side: the one place its proportions live. With a
/// picture, the title and the picture at the left, the choices at the right. Without one, the choices take the whole
/// width, their rows two beside each other.
public enum PicturePageColumns {
    /// The design's page: 396 for the picture, 22 between, 304 for the choices.
    private static let drawn: (picture: CGFloat, gap: CGFloat, choices: CGFloat) = (396, 22, 304)
    /// Between two rows beside each other, and the least each needs.
    public static let pairGap: CGFloat = 34
    private static let leastRow: CGFloat = 280
    /// Choices taller than this many rows stop being centred: they start near the top.
    private static let centredRows: CGFloat = 7
    private static let tallTop: CGFloat = 56

    public static func widths(in width: CGFloat) -> (picture: CGFloat, choices: CGFloat) {
        let whole: CGFloat = drawn.picture + drawn.gap + drawn.choices
        return (width * drawn.picture / whole, width * drawn.choices / whole)
    }

    /// Half the page less the gap, where there is room for two rows beside each other; nil where there is not.
    public static func pairWidth(in width: CGFloat) -> CGFloat? {
        let half: CGFloat = (width - pairGap) / 2
        return half >= leastRow ? half : nil
    }

    public struct Tops: Equatable, Sendable {
        public let picture: CGFloat
        public let choices: CGFloat
        /// The whole page's height: the screen's, or more when a column needs to scroll.
        public let height: CGFloat
    }

    /// `header` counts the gap under the title, `choices` the page's selector over them, `row` is one row's height and
    /// `height` what the screen shows at once, above the ask field.
    public static func tops(
        header: CGFloat, picture: CGFloat, choices: CGFloat, row: CGFloat, in height: CGFloat
    ) -> Tops {
        let pictureTop: CGFloat = header + max(0, height - header - picture) / 2
        let isTall = choices > centredRows * row
        let choicesTop: CGFloat = isTall ? tallTop : max(0, height - choices) / 2
        return Tops(
            picture: pictureTop, choices: choicesTop,
            height: max(height, pictureTop + picture, choicesTop + choices))
    }

    /// Whether the title and the picture stay in view while longer choices scroll: there is a picture, and both fit the
    /// screen, give or take a rounding. It counts sizes alone, so scrolling can't change the answer.
    public static func isPictureStaying(header: CGFloat, picture: CGFloat, in height: CGFloat) -> Bool {
        picture > 0
            && tops(header: header, picture: picture, choices: 0, row: 0, in: height).picture + picture <= height + 1
    }

    /// Where choices alone on the page start: centred under the title, or right under it when they are many.
    public static func topWithoutPicture(
        header: CGFloat, choices: CGFloat, row: CGFloat, in height: CGFloat
    ) -> CGFloat {
        // Two beside each other: as many rows stand half as high.
        choices > centredRows / 2 * row ? header : header + max(0, height - header - choices) / 2
    }
}
