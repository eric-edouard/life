import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct TextBubble<Media: View>: View {
    let text: String
    let look: ChatLook
    var isMine = false
    var isLastOfRun = true
    var quote: MessageQuote?
    /// "21:04".
    let time: String
    var delivery: ChatMessage.Delivery?
    var isEdited = false
    var openVersions: () -> Void = {}
    /// The photo or video it captions, drawn edge to edge in the bubble but for a thin rim of its fill.
    @ViewBuilder var media: Media

    private var tone: BubbleTone { isMine ? .sent : .theirs }
    /// The rim the media keeps inside the bubble's padding (11 by 7), as WhatsApp draws it.
    private static var rim: CGFloat { 3 }

    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    var body: some View {
        MessageBubble(tone: tone, look: look, isLastOfRun: isLastOfRun) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                media
                    .clipShape(.rect(cornerRadius: look.radius - Self.rim))
                    .padding(.horizontal, Self.rim - 11).padding(.top, Self.rim - 7)
                if let quote { quoteView(quote) }
                // The foot after the last line's words, wrapping under them when the line is full.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) {
                        words; foot
                    }
                    VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
                        words.frame(maxWidth: .infinity, alignment: .leading)
                        foot
                    }
                }
            }
        }
        .font(.body15)
        .messageSide(isMine: isMine)
    }

    private var words: some View {
        Text(Self.linked(text, in: Palette.ai)).tint(Palette.ai).textSelection(.disabled)
    }

    private var foot: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            if isEdited {
                Button(GlanceCopy.edited, action: openVersions).buttonStyle(.plain)
                    .accessibilityHint("Shows every version")
            }
            Text(time).monospacedDigit()
            if let delivery { DeliveryTicks(delivery: delivery) }
        }
        .font(.meta)
        .foregroundStyle(look.ink(tone).opacity(Metrics.Opacity.dim * 1.4))
        .fixedSize()
    }

    private func quoteView(_ quote: MessageQuote) -> some View {
        Button(action: quote.jump) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                if let sender = quote.sender { Text(sender).font(.heading) }
                Text(quote.preview).font(.line).lineLimit(
                    typeSize.isAccessibilitySize ? Metrics.messagePreviewLines : 1
                ).opacity(
                    Metrics.Opacity.dim * 1.6)
            }
            .foregroundStyle(look.ink(tone))
            .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs)
            .padding(.leading, Metrics.Spacing.tight)
            .frame(maxWidth: .infinity, alignment: .leading)
            // One quiet quote (the card rule): a neutral shade of the bubble's ink, a muted bar at its left.
            .background(
                look.ink(tone).opacity(Metrics.Opacity.wash / 2), in: .rect(cornerRadius: Metrics.Radius.control)
            )
            .overlay(alignment: .leading) {
                look.ink(tone).opacity(Metrics.Opacity.dim).frame(width: Metrics.Spacing.tight)
            }
            .clipShape(.rect(cornerRadius: Metrics.Radius.control))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Reply to \(quote.sender ?? "a message"): \(quote.preview)")
        .accessibilityHint("Shows the message")
    }

    /// The words with every link the system finds made a link, in `colour`.
    static func linked(_ text: String, in colour: Color) -> AttributedString {
        var words = AttributedString(text)
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else {
            return words
        }
        for match in detector.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let url = match.url, let range = Range(match.range, in: text),
                let start = AttributedString.Index(range.lowerBound, within: words),
                let end = AttributedString.Index(range.upperBound, within: words)
            else { continue }
            words[start..<end].link = url
            words[start..<end].foregroundColor = colour
        }
        return words
    }
}
