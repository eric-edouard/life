import LifeWire
import SwiftUI
import UIKit

/// What a bubble is, which picks its fill and its ink together (`ChatLook.fill`, `ChatLook.ink`).
public enum BubbleTone: Sendable {
    /// Theirs: Life's grey in dark, white on the light page (`ChatLook.theirs`).
    case theirs
    /// His, sent: the network's own colour.
    case sent
    /// His, not sent (a draft) or earlier in a draft's strip: Life's ink on a wash of the network's colour.
    case washed
}

/// One message's bubble (`ChatLook`): round, but for the corners on the sender's side that meet another bubble of its run
/// (`ChatRuns`), padded and filled; a draft's dashed until it is sent. Its fill and its words' colour come
/// as one pair from its tone, so the words always read on it. A draft card's chat strip and a chat page draw the same
/// one.
public struct MessageBubble<Content: View>: View {
    public let tone: BubbleTone
    public let look: ChatLook
    /// The first and the last of its run: a corner that meets no other bubble stays round.
    public var isFirstOfRun = true
    public var isLastOfRun = true
    /// A draft not sent yet: an outline in the network's colour.
    public var isDashed = false
    @ViewBuilder public var content: Content

    public init(
        tone: BubbleTone, look: ChatLook, isFirstOfRun: Bool = true, isLastOfRun: Bool = true, isDashed: Bool = false,
        @ViewBuilder content: () -> Content
    ) {
        (self.tone, self.look, self.isDashed) = (tone, look, isDashed)
        (self.isFirstOfRun, self.isLastOfRun) = (isFirstOfRun, isLastOfRun)
        self.content = content()
    }

    public var body: some View {
        let shape = look.bubble(isMine: tone != .theirs, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun)
        content
            .foregroundStyle(look.ink(tone))
            .padding(.horizontal, ChatLook.insetX).padding(.vertical, ChatLook.insetY)
            .background(look.fill(tone), in: shape)
            .overlay {
                if isDashed {
                    shape.strokeBorder(look.accent.opacity(Metrics.Opacity.pending), style: ChatLook.dashed)
                }
            }
    }
}

/// A network's look in a chat, keyed by its channel: its colours (`ChatColours`, Kit, where their contrast is checked)
/// and how it quotes, never what a chat can do. Every network's bubble has the one shape. A network it doesn't know
/// takes Life's filled look.
public struct ChatLook {
    /// Widest rendered bubble in a message row, so trailing-edge affordances (such as swipe-to-reply) sit right next
    /// to the bubble rather than across the row.
    public enum BubbleWidthPreference: PreferenceKey {
        public static let defaultValue: CGFloat = 0
        public static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
            value = max(value, nextValue())
        }
    }

    public var sent: AnyShapeStyle
    /// `sent` as one colour, what glass takes: Send's (glass takes no gradient).
    public var sentTint: Color
    public var text: Color
    public var quoteTint: Color
    /// The network's own colour: a draft's outline and wash, the mark that opens the chat.
    public var accent: Color
    /// A quote's sender on his sent bubble, and its bar where the network draws one.
    public var bar: Color
    public var hasQuoteBar = false
    public var mention: Color
    /// A resolved `@mention`'s colour on a drafted (washed) bubble.
    public var draftMention: Color
    /// A file then its words as a second bubble, as it will really arrive (Messages.app).
    public var isCaptionApart = false
    /// Source channel name for syntax flavor (`whatsapp`/`messenger`/`instagram` vs standard Markdown); never capabilities.
    public var channel: String?

    /// Every bubble's corner: a one-line bubble reads as a pill.
    public static let radius: CGFloat = 20
    /// A corner on the sender's side that meets another bubble of the same run.
    public static let joinedRadius: CGFloat = 6
    /// The air inside a bubble, beside its words and over them.
    public static let insetX: CGFloat = Metrics.Spacing.content
    public static let insetY: CGFloat = 9

    /// A draft's outline until it is sent.
    public static let dashed = StrokeStyle(lineWidth: 1.25, dash: [5, 3.5])

    /// A group's sender colours, in the order they first wrote.
    public static let senders = [
        Palette.token(dark: 0xffb162, light: 0xb5640a), Palette.token(dark: 0x7bc8f6, light: 0x0f6fa8),
        Palette.token(dark: 0xe28fd1, light: 0xa23c8f),
    ]

    /// A tone's fill.
    public func fill(_ tone: BubbleTone) -> AnyShapeStyle {
        switch tone {
        case .theirs: AnyShapeStyle(Self.theirs)
        case .sent: sent
        case .washed: AnyShapeStyle(accent.opacity(Metrics.Opacity.wash))
        }
    }

    /// A tone's words.
    public func ink(_ tone: BubbleTone) -> Color { tone == .sent ? text : Palette.fg }

    /// A resolved `@mention`'s colour on `tone`: the network's own on a sent bubble, and a colour that reads on the
    /// draft's wash in both themes.
    public func mention(_ tone: BubbleTone) -> Color { tone == .sent ? mention : draftMention }

    /// A bubble's words (`runs`), each resolved `@Name` mention drawn bold in `mention(tone)` so it stands apart from
    /// plain text before he sends.
    public func mentionText(_ runs: [RequestForOwner.Draft.TextRun], tone: BubbleTone) -> Text {
        runs.reduce(Text(verbatim: "")) { all, run in
            let piece: Text = run.isMention ? Text(run.text).bold().foregroundStyle(mention(tone)) : Text(run.text)
            return Text("\(all)\(piece)")
        }
    }

    public static func of(_ channel: String?) -> ChatLook {
        guard let colours = ChatColours.of(channel) else {
            return ChatLook(
                sent: AnyShapeStyle(Palette.fg), sentTint: Palette.fg, text: Palette.on, quoteTint: shade(0.22, 0.08),
                accent: Palette.fg,
                bar: Palette.on, mention: Palette.on, draftMention: Palette.ai)
        }
        let color = { (pair: ChatColours.Pair) in Palette.token(dark: pair.dark, light: pair.light) }
        let stops = colours.sent.map(color)
        let quote: (dark: Double, light: Double) =
            switch channel {
            case "whatsapp": (0.22, 0.07)
            case "line": (0.16, 0.12)
            case "telegram": (0.2, 0.06)
            default: (0.18, 0.14)
            }
        return ChatLook(
            sent: stops.count > 1
                ? AnyShapeStyle(LinearGradient(colors: stops, startPoint: .topLeading, endPoint: .bottomTrailing))
                : AnyShapeStyle(stops[0]),
            sentTint: stops[0],
            text: color(colours.text), quoteTint: shade(quote.dark, quote.light), accent: color(colours.accent),
            bar: color(colours.bar), hasQuoteBar: channel == "whatsapp", mention: color(colours.mention),
            draftMention: color(colours.draftMention), isCaptionApart: channel == "imessage", channel: channel)
    }

    /// Theirs: `Palette.glass` (cream at 14%) in dark; white in light, as the networks draw a received bubble on their
    /// light ground, so it stands off the page (UI review, 9 Dec).
    nonisolated static let theirs = Color(
        uiColor: UIColor {
            $0.userInterfaceStyle == .light
                ? .white : UIColor(red: 1, green: 0xf8 / 255, blue: 0xea / 255, alpha: 0.14)
        })

    /// Black at a strength for dark and one for light: a quote's inset on the bubble.
    /// Nonisolated, as `Palette`'s: SwiftUI resolves the colour on its render thread.
    nonisolated private static func shade(_ dark: Double, _ light: Double) -> Color {
        Color(uiColor: UIColor { UIColor(white: 0, alpha: $0.userInterfaceStyle == .light ? light : dark) })
    }

    /// A bubble's shape: round, but for the corners on the sender's side that meet the bubble before it or after it in
    /// its run. `inset`: what sits that far inside its edge (a captioned photo), its corners concentric with it.
    public func bubble(isMine: Bool, isFirstOfRun: Bool = true, isLastOfRun: Bool = true, inset: CGFloat = 0)
        -> UnevenRoundedRectangle
    {
        let round = Self.radius - inset
        let top = isFirstOfRun ? round : Self.joinedRadius - inset
        let foot = isLastOfRun ? round : Self.joinedRadius - inset
        return UnevenRoundedRectangle(
            topLeadingRadius: isMine ? round : top, bottomLeadingRadius: isMine ? round : foot,
            bottomTrailingRadius: isMine ? foot : round, topTrailingRadius: isMine ? top : round)
    }
}

extension EnvironmentValues {
    /// Maximum outer width of a centered reading column (`.infinity` on phone; `Metrics.desktopReadingWidth` on Mac Catalyst).
    @Entry public var readingWidth: CGFloat = .infinity
}

private struct MessageSideModifier<Beside: View>: ViewModifier {
    let isMine: Bool
    let beside: Beside
    @Environment(\.readingWidth) private var readingWidth

    func body(content: Content) -> some View {
        let cap = readingWidth
        content
            .fixedSize(horizontal: false, vertical: true)
            .reportBubbleWidth()
            .containerRelativeFrame(.horizontal, alignment: isMine ? .trailing : .leading) { width, _ in
                min(width, cap) * 0.72
            }
            .overlay(alignment: isMine ? .leading : .trailing) { beside }
            .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
    }
}

extension View {
    /// Reports this bubble's rendered width up to its row (`ChatLook.BubbleWidthPreference`).
    public func reportBubbleWidth() -> some View {
        background {
            GeometryReader { proxy in
                Color.clear.preference(key: ChatLook.BubbleWidthPreference.self, value: proxy.size.width)
            }
        }
    }

    /// One message on its side, wrapping at about 80% of the strip's width (the prototype's `.cm`): 72% of the
    /// container SwiftUI measures from, capped to `readingWidth` so wide desktop windows never overflow the column.
    public func messageSide(isMine: Bool) -> some View {
        messageSide(isMine: isMine, beside: EmptyView())
    }

    /// The same, with `beside` hung on the inner edge of the room a message may take, where every message's lines up:
    /// one column whatever each one's width.
    public func messageSide(isMine: Bool, beside: some View) -> some View {
        modifier(MessageSideModifier(isMine: isMine, beside: beside))
    }
}

/// Rows one under the other, each as wide as the widest needs: a row that fills its width (a quote inside a bubble)
/// fills theirs, never the whole room available, so a short reply stays a compact chat bubble.
public struct BubbleHuggingColumn: Layout {
    public let spacing: CGFloat

    public init(spacing: CGFloat) {
        self.spacing = spacing
    }

    private func width(_ room: CGFloat?, _ rows: Subviews) -> CGFloat {
        rows.map { row in
            let own = row.sizeThatFits(.unspecified).width
            return row.sizeThatFits(.init(width: min(own, room ?? own), height: nil)).width
        }.max() ?? 0
    }

    public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let width = width(proposal.width, subviews)
        let heights = subviews.map { $0.sizeThatFits(.init(width: width, height: nil)).height }
        return CGSize(width: width, height: heights.reduce(0, +) + spacing * CGFloat(max(subviews.count - 1, 0)))
    }

    public func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        var y = bounds.minY
        let room = ProposedViewSize(width: bounds.width, height: nil)
        for row in subviews {
            row.place(at: CGPoint(x: bounds.minX, y: y), proposal: room)
            y += row.sizeThatFits(room).height + spacing
        }
    }
}

/// What leaves Life for the app that holds a chat or its file ("Open in WhatsApp", "Check in WhatsApp"): `ai` words and
/// the open mark, one look wherever it shows. Laid out at its words, its 44 pt tap frame reaching past them, so it sits on
/// the 8 pt rhythm under what it follows.
