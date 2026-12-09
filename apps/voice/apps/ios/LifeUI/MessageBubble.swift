import LifeConnector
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

/// One message's bubble in its network's shape (`ChatLook`): its radius, the foot corner on the sender's side when it
/// closes a run (`ChatRuns`), padded and filled; a draft's dashed until it is sent. Its fill and its words' colour come
/// as one pair from its tone, so the words always read on it. A draft card's chat strip and a chat page draw the same
/// one.
public struct MessageBubble<Content: View>: View {
    public let tone: BubbleTone
    public let look: ChatLook
    /// The last of its run: its foot on the sender's side takes the network's foot corner.
    public var isLastOfRun = true
    /// A draft not sent yet: an outline in the network's colour.
    public var isDashed = false
    @ViewBuilder public var content: Content

    public init(
        tone: BubbleTone, look: ChatLook, isLastOfRun: Bool = true, isDashed: Bool = false,
        @ViewBuilder content: () -> Content
    ) {
        (self.tone, self.look, self.isLastOfRun, self.isDashed) = (tone, look, isLastOfRun, isDashed)
        self.content = content()
    }

    public var body: some View {
        let shape = look.bubble(isMine: tone != .theirs, isLastOfRun: isLastOfRun)
        content
            .foregroundStyle(look.ink(tone))
            .padding(.horizontal, 11).padding(.vertical, 7)
            .background(look.fill(tone), in: shape)
            .overlay { if isDashed { shape.strokeBorder(look.accent, style: ChatLook.dashed) } }
    }
}

/// A network's look in a chat, keyed by its channel: its colours (`ChatColours`, Kit, where their contrast is checked)
/// and its bubble's shape, never what a chat can do. A network it doesn't know takes Life's filled look.
public struct ChatLook {
    public var sent: AnyShapeStyle
    public var text: Color
    public var quoteTint: Color
    /// The network's own colour: a draft's outline and wash, the mark that opens the chat.
    public var accent: Color
    /// A quote's sender on his sent bubble, and its bar where the network draws one.
    public var bar: Color
    public var hasQuoteBar = false
    public var mention: Color
    public var radius: CGFloat
    /// The corner on the sender's side of a run's last bubble.
    public var footRadius: CGFloat
    /// A file then its words as a second bubble, as it will really arrive (Messages.app).
    public var isCaptionApart = false

    /// A draft's outline until it is sent.
    public static let dashed = StrokeStyle(lineWidth: 1.5, dash: [5, 3])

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

    public static func of(_ channel: String?) -> ChatLook {
        guard let colours = ChatColours.of(channel) else {
            return ChatLook(
                sent: AnyShapeStyle(Palette.fg), text: Palette.on, quoteTint: shade(0.22, 0.08), accent: Palette.fg,
                bar: Palette.on, mention: Palette.on, radius: 16, footRadius: 4)
        }
        let color = { (pair: ChatColours.Pair) in Palette.token(dark: pair.dark, light: pair.light) }
        let stops = colours.sent.map(color)
        let shape: (radius: CGFloat, foot: CGFloat, quote: (Double, Double)) =
            switch channel {
            case "whatsapp": (12, 3, (0.22, 0.07))
            case "imessage": (18, 6, (0.18, 0.14))
            case "line": (16, 4, (0.16, 0.12))
            case "telegram": (14, 4, (0.2, 0.06))
            case "messenger": (18, 5, (0.18, 0.14))
            default: (20, 6, (0.18, 0.14))
            }
        return ChatLook(
            sent: stops.count > 1
                ? AnyShapeStyle(LinearGradient(colors: stops, startPoint: .topLeading, endPoint: .bottomTrailing))
                : AnyShapeStyle(stops[0]),
            text: color(colours.text), quoteTint: shade(shape.quote.0, shape.quote.1), accent: color(colours.accent),
            bar: color(colours.bar), hasQuoteBar: channel == "whatsapp", mention: color(colours.mention),
            radius: shape.radius, footRadius: shape.foot, isCaptionApart: channel == "imessage")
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
    private nonisolated static func shade(_ dark: Double, _ light: Double) -> Color {
        Color(uiColor: UIColor { UIColor(white: 0, alpha: $0.userInterfaceStyle == .light ? light : dark) })
    }

    /// The network's bubble: round, but for the foot corner on the sender's side of a run's last one.
    public func bubble(isMine: Bool, isLastOfRun: Bool = true) -> UnevenRoundedRectangle {
        let (r, t) = (radius, isLastOfRun ? footRadius : radius)
        return UnevenRoundedRectangle(
            topLeadingRadius: r, bottomLeadingRadius: isMine ? r : t, bottomTrailingRadius: isMine ? t : r,
            topTrailingRadius: r)
    }
}

extension View {
    /// One message on its side, wrapping at about 80% of the strip's width (the prototype's `.cm`): 72% of the
    /// container SwiftUI measures from.
    public func messageSide(isMine: Bool) -> some View {
        messageSide(isMine: isMine, beside: EmptyView())
    }

    /// The same, with `beside` hung on the inner edge of the room a message may take, where every message's lines up:
    /// one column whatever each one's width.
    public func messageSide(isMine: Bool, beside: some View) -> some View {
        fixedSize(horizontal: false, vertical: true)
            .containerRelativeFrame(.horizontal, alignment: isMine ? .trailing : .leading) { width, _ in width * 0.72 }
            .overlay(alignment: isMine ? .leading : .trailing) { beside }
            .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
    }
}

/// What leaves Life for the app that holds a chat or its file ("Open in WhatsApp", "Check in WhatsApp"): `ai` words and
/// the open mark, one look wherever it shows. Laid out at its words, its 44 pt tap frame reaching past them, so it sits on
/// the 8 pt rhythm under what it follows.
public struct OpenInAppLink: View {
    public let title: String
    public let url: URL
    @Environment(\.dynamicTypeSize) private var typeSize

    public init(_ title: String, url: URL) { (self.title, self.url) = (title, url) }

    public var body: some View {
        Link(destination: url) {
            HStack(spacing: Metrics.Spacing.xs / 2) {
                Text(title).font(.lineStrong)
                Glyph(.open, size: Metrics.Chat.badge)
            }
            .foregroundStyle(Palette.ai)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .accessibilityLabel(title)
        .accessibilityHint("Opens another app")
        .accessibilityAddTraits(.isLink)
        .padding(.vertical, -reach)
    }

    /// How far the tap frame runs past the words, above and below.
    private var reach: CGFloat {
        max(0, (Metrics.tapTarget - TypeStep.lineStrong.uiFont(at: typeSize).lineHeight) / 2)
    }
}
