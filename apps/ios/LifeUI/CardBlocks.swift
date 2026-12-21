import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

// A card's parts, drawn by its one body (`RequestCard`) in the app and the expanded notification: sentences, quoted
// messages, need rows, amounts, the payee's QR code, calendar events and the plan's sentence. Not Life's
// answer blocks: those are the app's `DesignSystem/*Block.swift`.

/// Lays views out left to right, starting a new line when the next one doesn't fit (words, chips).
public struct FlowLayout: Layout {
    public var spacing: CGFloat = 0
    public var rowSpacing: CGFloat?
    public init(spacing: CGFloat = 0, rowSpacing: CGFloat? = nil) {
        self.spacing = spacing
        self.rowSpacing = rowSpacing
    }

    public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let frames = frames(width: proposal.width ?? .infinity, subviews: subviews)
        return CGSize(width: proposal.width ?? frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }

    public func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        for (subview, frame) in zip(subviews, frames(width: bounds.width, subviews: subviews)) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                proposal: ProposedViewSize(frame.size))
        }
    }

    private func frames(width: CGFloat, subviews: Subviews) -> [CGRect] {
        var frames: [CGRect] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var lineHeight: CGFloat = 0
        for subview in subviews {
            var size = subview.sizeThatFits(.unspecified)
            if size.width > width { size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            if x > 0, x + size.width > width {
                x = 0
                y += lineHeight + (rowSpacing ?? spacing)
                lineHeight = 0
            }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return frames
    }
}

extension String {
    /// A title without the date as the server wrote it ("Parents' meeting, 2026-11-19 18:00"): the slot says when.
    public var withoutRawDate: String {
        replacingOccurrences(of: #",?\s*\d{4}-\d{2}-\d{2}(\s+\d{2}:\d{2})?"#, with: "", options: .regularExpression)
    }
    public var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// A sentence of Life's, `**bold**` honoured.

/// A message an ask rests on, as its chat shows it to him: its words in their bubble, their English under them when
/// in another language (`MessageTranslation`), then where and when it was said ("LINE, Thu 8 Oct").

/// A box of rows: a glyph, a fact, a copy or open mark when it has one. A copy shows a tick for 2 s: copied.

/// The amount to pay, large (the original prototype's payment box).

/// A copy mark: a round clear-glass button; a tap copies `text`, the mark turns to a tick and a "Copied" capsule
/// springs up above it for 2 s, with a tap of the haptics. It stays by the button: nothing draws over the thread.

/// The payee's QR the phone draws: the code large on white, the amount, and where it came from.

/// An event as its slot: the title and when, where, and its reminders as pills.

/// A plan as one sentence: Life's steps in the first person, his own named as his (owner's pick: planned steps C v2).
/// Rendered as plain text so agent-supplied step text can never inject arbitrary-scheme Markdown links.

/// What a tap on a pill leads to, one muted line ("Yes: I list her under Fernway.").
