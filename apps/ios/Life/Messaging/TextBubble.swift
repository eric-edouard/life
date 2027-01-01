import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// The rim of fill around captioned media, as WhatsApp draws it.
private let kCaptionedMediaRim: CGFloat = 3
private let kQuoteHighlightMultiplier: Double = 1.5

/// One message of words in its network's bubble: the photo or video it captions (inside the bubble, as the network
/// draws it), the quote it replies to, then its words with their links in `ai`. No time in it (the owner, 23 Dec 2026):
/// his long press says when, and `MessageCaption` under it how far his newest went.
struct TextBubble<Media: View>: View {
    internal let text: String
    let look: ChatLook
    var isMine = false
    var isFirstOfRun = true
    var isLastOfRun = true
    var quote: MessageQuote?
    var isPending = false
    /// Flashes a soft tint clipped strictly to this bubble's shape after a quote jump.
    internal var isHighlighted: Bool = false
    internal var mentions: [RequestForOwner.Draft.Mention] = []
    /// Per-chat formatting capabilities (`ChatTakes.formatting`); nil renders plain text.
    internal var formatting: [String]?
    /// The street addresses in `text` (`ChatMessage.addresses`): a tap asks for a maps app.
    internal var addresses: [String] = []
    /// What it says in his language, on its own inset under the words.
    var translation: ChatTranslation?
    /// The photo or video it captions, drawn edge to edge in the bubble but for a thin rim of its fill.
    @ViewBuilder var media: Media

    private var tone: BubbleTone { isMine ? .sent : .theirs }

    var body: some View {
        MessageBubble(tone: tone, look: look, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun) {
            // With a quote, as wide as the wider of the two: a short reply stays a short bubble.
            let column =
                quote == nil
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.xs))
                : AnyLayout(BubbleHuggingColumn(spacing: Metrics.Spacing.xs))
            column {
                media
                    .clipShape(
                        look.bubble(
                            isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun,
                            inset: kCaptionedMediaRim)
                    )
                    .padding(.horizontal, kCaptionedMediaRim - ChatLook.insetX)
                    .padding(.top, kCaptionedMediaRim - ChatLook.insetY)
                if let quote { quoteView(quote) }
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    words
                    translation
                }
            }
        }
        .stands(as: "bubble: \(text)")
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
        ChatFormattedText(
            text: text,
            formatting: formatting,
            channel: look.channel,
            linkColour: Palette.ai,
            ink: look.ink(tone),
            mentions: mentions,
            mentionColour: look.mention(tone),
            addresses: addresses
        )
        .textSelection(.disabled)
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
}
