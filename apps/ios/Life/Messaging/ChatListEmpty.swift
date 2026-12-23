import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// What a chat list says where its rows would be (§10.2), one look for every Messaging empty state: no messaging source
/// yet, a filter with no chats, nothing archived. Its mark in a quiet disc, a title (no full stop) and one muted line
/// saying what fills it, centred a fixed step under what is above, so "Archived (N)" follows at the list's spacing.
struct ChatListEmpty: View {
    let title: String
    let message: String
    var mark: Glyph.Mark = .bubble

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Glyph(mark, size: Metrics.Chat.rowFace / 2).foregroundStyle(Palette.muted)
                .frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace)
                .background(Palette.tint, in: .circle)
                .padding(.bottom, Metrics.Spacing.xs)
            Text(title).font(.header).foregroundStyle(Palette.fg)
            Text(message).font(.body15).foregroundStyle(Palette.muted)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, Metrics.Spacing.xl).padding(.top, Metrics.Spacing.xl).padding(.bottom, Metrics.Spacing.l)
        .accessibilityElement(children: .combine)
    }
}
