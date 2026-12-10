/// A network's own bubble colours (decision 82), as numbers so Kit can check them: `ChatLook` (LifeUI) draws them, and
/// `ChatColoursTests` holds every text to its fill's contrast. With the pendant's drawing, the one place a colour is
/// written outside Life's palette (`apps/ios/AGENTS.md`). A network not listed takes Life's own look.
public struct ChatColours: Sendable, Equatable {
    /// One colour, dark then light.
    public struct Pair: Sendable, Equatable {
        public let dark: UInt32
        public let light: UInt32
        public init(dark: UInt32, light: UInt32) { (self.dark, self.light) = (dark, light) }
        init(_ both: UInt32) { (dark, light) = (both, both) }
    }

    /// His sent bubble: one colour, or a gradient's stops.
    public let sent: [Pair]
    /// His words on it.
    public let text: Pair
    /// The network's own colour: a draft's outline and wash, his earlier lines' wash, the mark that opens the chat.
    public let accent: Pair
    /// A quote's sender on his sent bubble, and its bar where the network draws one.
    public let bar: Pair
    public let mention: Pair

    /// Each network with a look of its own, in Life's order.
    public static let networks = ["whatsapp", "imessage", "line", "telegram", "messenger", "instagram"]

    public static func of(_ channel: String?) -> ChatColours? {
        switch channel {
        case "whatsapp":
            ChatColours(
                sent: [Pair(dark: 0x005c4b, light: 0xd9fdd3)], text: Pair(dark: 0xe9edef, light: 0x111b21),
                accent: Pair(dark: 0x06cf9c, light: 0x1fa855), bar: Pair(dark: 0x06cf9c, light: 0x1fa855),
                mention: Pair(dark: 0x53bdeb, light: 0x027eb5))
        case "imessage":
            ChatColours(
                sent: [Pair(0x0a84ff)], text: Pair(0xffffff), accent: Pair(dark: 0x64b0ff, light: 0x0a84ff),
                bar: Pair(dark: 0xdbeaff, light: 0xe3efff), mention: Pair(0xffffff))
        case "line":
            // LINE's green takes dark words, as LINE draws them: white on it can't be read.
            ChatColours(
                sent: [Pair(0x06c755)], text: Pair(0x111111), accent: Pair(0x06c755), bar: Pair(0x0b4d27),
                mention: Pair(0x0b4d27))
        case "telegram":
            // Its own light green a step deeper than its wallpaper's, so it stands off Life's plain grey and apart
            // from WhatsApp's mint.
            ChatColours(
                sent: [Pair(dark: 0x2b5278, light: 0xdcf2bf)], text: Pair(dark: 0xffffff, light: 0x000000),
                accent: Pair(dark: 0x6ab3f3, light: 0x3a8e26), bar: Pair(dark: 0x6ab3f3, light: 0x3a8e26),
                mention: Pair(dark: 0x8ecbff, light: 0x168acd))
        case "messenger":
            ChatColours(
                sent: [Pair(0x0866ff)], text: Pair(0xffffff), accent: Pair(0x0866ff),
                bar: Pair(dark: 0xdbe8ff, light: 0xe6efff), mention: Pair(0xffffff))
        case "instagram":
            ChatColours(
                sent: [Pair(0x7a3cf7), Pair(0x2f6bff)], text: Pair(0xffffff), accent: Pair(0x7a3cf7),
                bar: Pair(dark: 0xe8dcff, light: 0xefe6ff), mention: Pair(0xffffff))
        default: nil
        }
    }
}
