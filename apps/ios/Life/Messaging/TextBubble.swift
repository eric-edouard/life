import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// The rim of fill around captioned media, as WhatsApp draws it.
private let kCaptionedMediaRim: CGFloat = 3
private let kQuoteHighlightMultiplier: Double = 1.5

/// One message of words in its network's bubble: the photo or video it captions (inside the bubble, as the network
/// draws it), the quote it replies to, then its words with their links in `ai`, and at their last line's foot the time,
/// "Edited" (a tap lists the versions) and, on his, how far it went: one tick sent, two delivered, two in `ai` read. Every
/// bubble has its foot, as each network's app draws it.
struct TextBubble<Media: View>: View {
    internal let text: String
    let look: ChatLook
    var isMine = false
    var isFirstOfRun = true
    var isLastOfRun = true
    var quote: MessageQuote?
    /// "21:04".
    let time: String
    var delivery: ChatMessage.Delivery?
    var isPending = false
    var isEdited = false
    /// Flashes a soft tint clipped strictly to this bubble's shape after a quote jump.
    internal var isHighlighted: Bool = false
    internal var mentions: [RequestForOwner.Draft.Mention] = []
    /// What it says in his language, on its own inset under the words.
    var translation: MessageTranslation?
    var openVersions: () -> Void = {}
    /// The photo or video it captions, drawn edge to edge in the bubble but for a thin rim of its fill.
    @ViewBuilder var media: Media

    private var tone: BubbleTone { isMine ? .sent : .theirs }

    var body: some View {
        MessageBubble(tone: tone, look: look, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                media
                    .clipShape(
                        look.bubble(
                            isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun,
                            inset: kCaptionedMediaRim)
                    )
                    .padding(.horizontal, kCaptionedMediaRim - ChatLook.insetX)
                    .padding(.top, kCaptionedMediaRim - ChatLook.insetY)
                if let quote { quoteView(quote) }
                // The foot after the last line's words, wrapping under them when the line is full.
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) {
                            words; foot
                        }
                        VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
                            words.frame(maxWidth: .infinity, alignment: .leading)
                            foot
                        }
                    }
                    translation
                }
            }
        }
        .overlay {
            if isHighlighted {
                look.bubble(isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun)
                    .fill(Palette.ai.opacity(Metrics.Opacity.wash * kQuoteHighlightMultiplier))
                    .allowsHitTesting(false)
                    .transition(.opacity)
            }
        }
        .opacity(isPending ? Metrics.Opacity.pending : 1)
        .font(.body15)
        .messageSide(isMine: isMine)
    }

    private var words: some View {
        Text(Self.linked(text, in: Palette.ai, mentions: mentions, mentionColour: look.mention(tone)))
            .tint(Palette.ai).textSelection(.disabled)
    }

    private var foot: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            if isEdited {
                Button(GlanceCopy.edited, action: openVersions).buttonStyle(.plain)
                    .accessibilityHint("Shows every version")
            }
            Text(time).monospacedDigit().opacity(isPending ? 0 : 1)
            if isPending {
                Glyph(.clock, size: Metrics.pieSmall).accessibilityHidden(true)
            } else if let delivery {
                DeliveryTicks(delivery: delivery)
            }
        }
        .font(.meta)
        .foregroundStyle(look.ink(tone).opacity(Metrics.Opacity.dim * 1.4))
        .fixedSize()
    }

    private func quoteView(_ quote: MessageQuote) -> some View {
        Button(action: quote.jump) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                if let sender = quote.sender { Text(sender).font(.heading) }
                Text(quote.preview).font(.line).accessibleLineLimit(accessibility: Metrics.messagePreviewLines).opacity(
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

    /// The words with every link the system finds made a link, in `colour`, and any resolved `@mention` drawn bold in
    /// `mentionColour`.
    private static func linked(
        _ text: String, in colour: Color, mentions: [RequestForOwner.Draft.Mention], mentionColour: Color
    ) -> AttributedString {
        var words = AttributedString()
        if mentions.isEmpty {
            words = AttributedString(text)
        } else {
            for run in RequestForOwner.Draft.TextRun.runs(in: text, mentions: mentions) {
                var part: AttributedString = .init(run.text)
                if run.isMention {
                    part.foregroundColor = mentionColour
                    part.inlinePresentationIntent = .stronglyEmphasized
                }
                words.append(part)
            }
        }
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
