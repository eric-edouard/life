import LifeWire
import ContextMarkdown
import SwiftUI

public struct QuoteSourceRow: View {
    public let source: QuoteSource
    public let step: TypeStep
    public init(source: QuoteSource, step: TypeStep) { (self.source, self.step) = (source, step) }
    @Environment(\.openURL) private var openURL

    public var body: some View {
        if let link = source.link {
            Button {
                if let url = link.opening(name: source.words) { openURL(url) }
            } label: {
                row(isOpening: true)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens the message")
        } else {
            row(isOpening: false)
        }
    }

    private static func mark(_ channel: QuoteSource.NetworkName) -> Glyph.Mark {
        switch channel {
        case .mail: .mail
        case .heard: .wave
        case .chat: .bubble
        }
    }

    private func row(isOpening: Bool) -> some View {
        HStack(spacing: Metrics.Spacing.compact) {
            if let channel = source.channel { Glyph(Self.mark(channel), size: 13) }
            Text(source.words).lineLimit(2)
            if isOpening { Glyph(.open, size: 13) }
        }
        .font(step)
        .foregroundStyle(Palette.muted)
        .padding(.leading, Metrics.Spacing.content)
        // A tappable one is a whole tap target tall; a plain one sits just under the quote.
        .frame(minHeight: isOpening ? Metrics.tapTarget : nil, alignment: .leading)
        .padding(.top, isOpening ? Metrics.Spacing.zero : Metrics.Spacing.xs)
        .contentShape(.rect)
    }
}
