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
    /// The one thing that fills it: its words, and the tap, given the id its page zooms out of.
    var action: (title: String, open: (String) -> Void)?
    @State private var zoomScope = UUID()

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            words
            if let action {
                let source = zoomID(zoomScope, "action")
                Button(action.title) { action.open(source) }
                    .buttonStyle(.pill(.filled))
                    .pageZoomSource(source)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, Metrics.Spacing.xl).padding(.top, Metrics.Spacing.xl).padding(.bottom, Metrics.Spacing.l)
    }

    private var words: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Glyph(mark, size: Metrics.Chat.rowFace / 2).foregroundStyle(Palette.muted)
                .frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace)
                .background(Palette.tint, in: .circle)
                .padding(.bottom, Metrics.Spacing.xs)
            Text(title).font(.header).foregroundStyle(Palette.fg)
            Text(message).font(.body15).foregroundStyle(Palette.muted)
        }
        .multilineTextAlignment(.center)
        .accessibilityElement(children: .combine)
    }
}
