/// The answer follows the field until its first line reaches the visible top.
public enum ThreadScroll: Equatable, Sendable {
    case top, bottom

    public static func answer(height: Double, viewport: Double, paused: Bool) -> Self? {
        guard !paused, height > 0, viewport > 0 else { return nil }
        return height >= viewport ? .top : .bottom
    }
}
