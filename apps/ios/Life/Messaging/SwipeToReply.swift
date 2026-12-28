import LifeUI
import SwiftUI
import UIKit

struct SwipeToReply: ViewModifier {
    private static let armsAt: CGFloat = 60
    private static let givesAt: CGFloat = 12
    private static let badgeGap: CGFloat = Metrics.Spacing.m
    private static let enterTravel: CGFloat = Metrics.Spacing.m
    private static let minBadgeScale: CGFloat = 0.5
    private static let pullScaleSpan: CGFloat = 0.35

    internal let isMine: Bool
    let reply: (() -> Void)?
    @State private var pull: CGFloat = 0
    @State private var bubbleWidth: CGFloat = 0

    private var progress: CGFloat { min(max(pull / Self.armsAt, 0), 1) }
    private var isArmed: Bool { reply != nil && pull >= Self.armsAt }
    private var badgeScale: CGFloat { isArmed ? 1 : Self.minBadgeScale + Self.pullScaleSpan * progress }
    private var anchorsFromLeading: Bool { !isMine && bubbleWidth > 0 }

    /// Keeps the reply glyph tucked `badgeGap` beside the bubble's trailing edge for both sides, gliding in/out smoothly.
    private var badgeOffsetX: CGFloat {
        let glide: CGFloat = (1 - progress) * Self.enterTravel
        if anchorsFromLeading {
            return max(bubbleWidth - pull + Self.badgeGap, Self.badgeGap) + glide
        }
        return min(-pull + Self.badgeGap + Metrics.Chat.badge, 0) + glide
    }

    func body(content: Content) -> some View {
        content
            .onPreferenceChange(ChatLook.BubbleWidthPreference.self) { bubbleWidth = $0 }
            .offset(x: -pull)
            .background(alignment: anchorsFromLeading ? .leading : .trailing) {
                if reply != nil {
                    Glyph(.reply, size: Metrics.Chat.badge)
                        .foregroundStyle(isArmed ? Palette.fg : Palette.muted)
                        .opacity(progress)
                        .scaleEffect(badgeScale)
                        .offset(x: badgeOffsetX)
                        .animation(Motion.thumbHome, value: isArmed)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .gesture(
                LeftwardPan { x in
                    Motion.animate(Motion.thumbFollows) {
                        pull = reply == nil ? Self.rubberBand(x, limit: Self.givesAt) : min(x, Self.armsAt * 1.3)
                    }
                } ended: { completed in
                    if completed, isArmed { reply?() }
                    Motion.animate(Motion.thumbHome) { pull = 0 }
                }
            )
            .haptic(.impact(weight: .light), trigger: isArmed) { _, armed in armed }
    }

    /// UIScrollView's rubber band: the further pulled, the less it gives, never past `limit`.
    private static func rubberBand(_ x: CGFloat, limit: CGFloat) -> CGFloat {
        limit * (1 - 1 / (x * 0.55 / limit + 1))
    }
}
