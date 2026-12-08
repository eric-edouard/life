import SwiftUI

/// One message's bubble in its network's shape (`ChatLook`): its radius, and the tail on the sender's foot when it closes
/// a run (`ChatRuns`), padded and filled; a draft's dashed until it is sent. A draft card's chat strip and a chat page
/// draw the same one.
public struct MessageBubble<Content: View>: View {
    public let isMine: Bool
    public let look: ChatLook
    /// His sent colour, a draft's wash, or theirs in Life's grey (`Palette.tint`).
    public var fill: AnyShapeStyle
    /// The last of its run: its foot takes the tail.
    public var hasTail = true
    /// A draft not sent yet: an outline in the platform's accent.
    public var isDashed = false
    @ViewBuilder public var content: Content

    public init(
        isMine: Bool, look: ChatLook, fill: AnyShapeStyle? = nil, hasTail: Bool = true, isDashed: Bool = false,
        @ViewBuilder content: () -> Content
    ) {
        (self.isMine, self.look, self.hasTail, self.isDashed) = (isMine, look, hasTail, isDashed)
        self.fill = fill ?? (isMine ? look.sent : AnyShapeStyle(Palette.tint))
        self.content = content()
    }

    public var body: some View {
        let shape = look.bubble(isMine: isMine, hasTail: hasTail)
        content
            .padding(.horizontal, 11).padding(.vertical, 7)
            .background(fill, in: shape)
            .overlay { if isDashed { shape.strokeBorder(look.bar, style: ChatLook.dashed) } }
    }
}

extension ChatLook {
    /// The network's bubble: round, but for the tail on the sender's foot.
    public func bubble(isMine: Bool, hasTail: Bool = true) -> UnevenRoundedRectangle {
        let (r, t) = (radius, hasTail ? tail : radius)
        return UnevenRoundedRectangle(
            topLeadingRadius: r, bottomLeadingRadius: isMine ? r : t, bottomTrailingRadius: isMine ? t : r,
            topTrailingRadius: r)
    }
}

extension View {
    /// One message on its side, wrapping at about 80% of the strip's width (the prototype's `.cm`): 72% of the
    /// container SwiftUI measures from.
    public func messageSide(isMine: Bool) -> some View {
        fixedSize(horizontal: false, vertical: true)
            .containerRelativeFrame(.horizontal, alignment: isMine ? .trailing : .leading) { width, _ in width * 0.72 }
            .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
    }
}
