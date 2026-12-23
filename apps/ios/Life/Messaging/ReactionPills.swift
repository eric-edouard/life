import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A message's reactions (§10.4), as capsules on its bubble's foot (mirrored on his side): the emoji and how many, on
/// the received bubble's fill, his own on the quiet `tint` with `fg` ink. A bubble takes them with `reactions(_:isOnMine:)`,
/// on its bottom edge as the networks draw them. A tap lists who reacted, read-only; his own on its way shows at half
/// strength until it went (the long press's `ReactionBar` adds and takes back).
struct ReactionPills: View {
    struct Reaction: Identifiable, Equatable {
        let emoji: String
        /// Who reacted with it, as the chat names them.
        let who: [String]
        let isMine: Bool
        /// His, asked and not yet gone (added or taken back).
        var isPending = false
        var id: String { emoji }
    }

    let reactions: [Reaction]
    /// On his bubble: the pills sit on his side.
    var isOnMine = false

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            ForEach(reactions) { reaction in
                Menu {
                    ForEach(reaction.who, id: \.self) { Text($0) }
                } label: {
                    HStack(spacing: Metrics.Spacing.optical) {
                        Text(reaction.emoji).font(.line)
                        if reaction.who.count > 1 {
                            Text("\(reaction.who.count)").font(reaction.isMine ? .metaStrong : .meta).monospacedDigit()
                                .foregroundStyle(reaction.isMine ? Palette.fg : Palette.muted)
                        }
                    }
                    .opacity(reaction.isPending ? 0.5 : 1)
                    .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.tight)
                    // Opaque under its fill, and a ring of the page round it: it stands clear of whatever it is on.
                    .pillFill(reaction.isMine ? Palette.tint : Palette.glass)
                    .pillFill(Palette.bg)
                    .padding(Metrics.Spacing.optical)
                    .pillFill(Palette.bg)
                    // The pill stays small on the bubble's foot; its tap reaches a 44 pt target round it.
                    .contentShape(.rect.inset(by: -Metrics.Spacing.m))
                }
                .menuStyle(.button).buttonStyle(.plain)
                .accessibilityLabel("\(reaction.emoji), \(StackedFaces.label(names: reaction.who, rest: 0))")
                .appears(.scale.combined(with: .opacity))
            }
        }
        // Inset onto the bubble's corner, never on its rounded edge.
        .padding(.horizontal, ChatLook.insetX)
        .frame(maxWidth: .infinity, alignment: isOnMine ? .trailing : .leading)
        .motion(Motion.react, value: reactions)
    }
}
