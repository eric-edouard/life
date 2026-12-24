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
                : AnyLayout(HuggingColumn(spacing: Metrics.Spacing.xs))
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
        TextBubbleLinks.linked(text, in: colour, mentions: mentions, mentionColour: mentionColour)
    }
}

private enum TextBubbleLinks {
    private static let linkDetector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

    private final class CachedLinked: NSObject {
        let value: AttributedString
        init(_ value: AttributedString) { self.value = value }
    }

    private static let cache: NSCache<NSString, CachedLinked> = {
        let cache = NSCache<NSString, CachedLinked>()
        cache.countLimit = 600
        return cache
    }()

    static func linked(
        _ text: String, in colour: Color, mentions: [RequestForOwner.Draft.Mention], mentionColour: Color
    ) -> AttributedString {
        let canCache = mentions.isEmpty
        if canCache, let cached = cache.object(forKey: text as NSString) {
            return cached.value
        }
        var words: AttributedString
        if mentions.isEmpty {
            words = AttributedString(text)
        } else {
            words = AttributedString()
            for run in RequestForOwner.Draft.TextRun.runs(in: text, mentions: mentions) {
                var part: AttributedString = .init(run.text)
                if run.isMention {
                    part.foregroundColor = mentionColour
                    part.inlinePresentationIntent = .stronglyEmphasized
                }
                words.append(part)
            }
        }
        // Fast path: skip NSDataDetector for plain text that cannot contain a URL or email link.
        if let detector = linkDetector,
            text.contains(".") || text.contains("://") || text.contains("@")
        {
            for match in detector.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                guard let url = match.url, let range = Range(match.range, in: text),
                    let start = AttributedString.Index(range.lowerBound, within: words),
                    let end = AttributedString.Index(range.upperBound, within: words)
                else { continue }
                words[start..<end].link = url
                words[start..<end].foregroundColor = colour
            }
        }
        if canCache {
            cache.setObject(CachedLinked(words), forKey: text as NSString)
        }
        return words
    }
}

/// Rows one under the other, each as wide as the widest needs: a row that fills its width (a quote) fills theirs, never
/// the room there is.
private struct HuggingColumn: Layout {
    let spacing: CGFloat

    private func width(_ room: CGFloat?, _ rows: Subviews) -> CGFloat {
        rows.map { row in
            let own = row.sizeThatFits(.unspecified).width
            return row.sizeThatFits(.init(width: min(own, room ?? own), height: nil)).width
        }.max() ?? 0
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let width = width(proposal.width, subviews)
        let heights = subviews.map { $0.sizeThatFits(.init(width: width, height: nil)).height }
        return CGSize(width: width, height: heights.reduce(0, +) + spacing * CGFloat(max(subviews.count - 1, 0)))
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        var y = bounds.minY
        let room = ProposedViewSize(width: bounds.width, height: nil)
        for row in subviews {
            row.place(at: CGPoint(x: bounds.minX, y: y), proposal: room)
            y += row.sizeThatFits(room).height + spacing
        }
    }
}
