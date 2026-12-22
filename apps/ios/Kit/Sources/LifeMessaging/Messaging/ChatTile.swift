import CoreGraphics

/// The one size a chat picture's tile takes (a photo, a video, a GIF), decided from its message's data alone, before
/// any byte of it is read: its tint, its picture and its failure all draw in this box, so a row never changes height as
/// it loads. The picture's own shape at the largest that fits `side` wide and `tallest` times as high; an unknown or
/// broken size is a `side` square. A picture longer than the bounds is held to them and fills its tile, its ends cut (a
/// tap shows it whole).
public enum ChatTile {
    /// The widest a tile's shape gets, and the narrowest: a phone's tall video keeps room for its time and its play mark.
    static let widest: CGFloat = 2.5
    static let narrowest: CGFloat = 0.6
    /// A tile's most height, in widths: a portrait stands taller than a landscape is wide, as a hand holds it.
    static let tallest: CGFloat = 1.25

    public static func size(width: Int?, height: Int?, side: CGFloat) -> CGSize {
        guard let width, let height, width > 0, height > 0 else { return CGSize(width: side, height: side) }
        let aspect = min(max(CGFloat(width) / CGFloat(height), narrowest), widest)
        let shownWidth = min(side, side * tallest * aspect)
        return CGSize(width: shownWidth.rounded(), height: (shownWidth / aspect).rounded())
    }
}
