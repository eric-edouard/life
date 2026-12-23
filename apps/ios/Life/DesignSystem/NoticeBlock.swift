import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A notice Life starts, an ask's header only: a round icon, the title, one muted line; no tap, no answers (the design
/// "into the chat", 30 Nov 2026).
struct NoticeBlock: View {
    let title: String
    var message: String?
    /// The trouble is over: a green tick leads its line (the notice settles where it stood).
    var isSettled = false
    var mark: Glyph.Mark?
    /// The tests' handle (`AID`).
    var id: String?
    /// The disc grows with the text size, so the mark stays inside it and inside the gutter.
    @ScaledMetric private var disc = Metrics.disc

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
            Group {
                if let mark { Glyph(mark, size: 20) } else { Image(systemName: "exclamationmark.circle") }
            }
            .font(.rowTitle).foregroundStyle(Palette.muted)
            .frame(width: disc, height: disc).background(Palette.tint, in: .circle)
            // The disc centres on the title's first line, however many lines it wraps to: that line's baseline sits
            // about a sixth of the disc under its centre (both grow with the text size).
            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + $0.height / 6 }
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                Text(title).font(.rowTitle).foregroundStyle(Palette.fg).multilineTextAlignment(.leading)
                if let message {
                    HStack(spacing: Metrics.Spacing.xs) {
                        if isSettled { Glyph(.tick, size: 13).foregroundStyle(Palette.ok) }
                        Text(message).font(.line).foregroundStyle(Palette.muted)
                    }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .frame(minHeight: Metrics.tapTarget)
        .accessibilityElement(children: .combine)
        .identified(id)
    }
}
