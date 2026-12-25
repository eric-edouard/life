import LifeWire
import LifeUI
import SwiftUI
import UIKit

// Messaging's pieces (spec §10.2, §10.4): a chat list's row and filter, a chat page's head and the lines between its
// bubbles. They take plain values; the screens map Kit's chat models onto them. Bubbles are `MessageBubble` (LifeUI),
// coloured by the network's `ChatLook`; nothing here writes a colour of its own.

extension ChatFace {
    init(_ party: Party) {
        self.init(name: party.name, kind: party.kind, picture: party.picture.map { .one($0.id) })
    }

    func drawn(size: CGFloat) -> Face {
        Face(name: name, kind: kind, pictureID: pictureID, size: size, isGroup: isGroup)
    }

    func badged(networks: [String]) -> some View {
        drawn(size: Metrics.Chat.rowFace)
            .overlay(alignment: .bottomTrailing) {
                // Each network's mark on a ring of the page's ground, stacked, the newest whole on top (the owner, 23 Dec 2026).
                if !networks.isEmpty {
                    HStack(spacing: -Metrics.Chat.badgeOverlap) {
                        ForEach(Array(networks.enumerated()), id: \.element) { place, network in
                            NetworkMark(network: network, size: Metrics.Chat.badge)
                                .padding(Metrics.Spacing.optical).background(Palette.bg, in: .circle)
                                .zIndex(Double(networks.count - place))
                        }
                    }
                    .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.optical)
                }
            }
    }
}

extension View {
    /// Cuts out, with a thin gap, the face of the same size (`kind`'s shape) that sits `offset` from this one: overlapping faces part
    /// without a stroke (the no-borders rule). Nil cuts nothing.
    @ViewBuilder func cutUnder(_ kind: Party.Kind?, size: CGFloat, at offset: CGSize?) -> some View {
        if let offset {
            mask {
                Rectangle().overlay {
                    Face.outline(kind, size: size * 1.16).frame(width: size * 1.16, height: size * 1.16).offset(offset)
                        .blendMode(.destinationOut)
                }
                .compositingGroup()
            }
        } else {
            self
        }
    }
}

extension View {
    /// A chat page under its head.
    func chatPageHead(_ head: ChatPageHead, zoomFrom: String? = nil) -> some View {
        modifier(ChatPageBar(head: head, zoomFrom: zoomFrom))
    }
}

extension View {
    /// A bubble with its reactions over its bottom edge, the room under it kept: they read as the bubble's, not a
    /// message of their own.
    func reactions(_ reactions: [ReactionPills.Reaction], isOnMine: Bool = false) -> some View {
        VStack(alignment: isOnMine ? .trailing : .leading, spacing: Metrics.Spacing.zero) {
            self
            ReactionPills(reactions: reactions, isOnMine: isOnMine)
                // Over the bubble's edge, and clear of the message under it.
                .padding(.top, -Metrics.Spacing.compact).padding(.bottom, Metrics.Spacing.xs)
                .appears(
                    .scale(scale: 0.3, anchor: isOnMine ? .topTrailing : .topLeading).combined(with: .opacity)
                        .animation(Motion.react)
                )
                .opensRoom(!reactions.isEmpty)
        }
    }
}
