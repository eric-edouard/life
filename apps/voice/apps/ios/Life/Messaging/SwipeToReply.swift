import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct SwipeToReply: ViewModifier {
    let reply: (() -> Void)?
    @State private var pull: CGFloat = 0

    private static let armsAt: CGFloat = 60
    private static let givesAt: CGFloat = 12
    private var isArmed: Bool { reply != nil && pull >= Self.armsAt }

    func body(content: Content) -> some View {
        content
            .offset(x: pull)
            .background(alignment: .leading) {
                if reply != nil, pull > 0 {
                    Glyph(.reply, size: Metrics.Chat.badge).foregroundStyle(Palette.muted)
                        .opacity(pull / Self.armsAt).scaleEffect(isArmed ? 1 : 0.7)
                        .accessibilityHidden(true)
                }
            }
            .gesture(
                RightwardPan { x in
                    Motion.animate(Motion.thumbFollows) {
                        pull = reply == nil ? Self.rubberBand(x, limit: Self.givesAt) : min(x, Self.armsAt * 1.3)
                    }
                } ended: {
                    if isArmed { reply?() }
                    Motion.animate(Motion.thumbHome) { pull = 0 }
                }
            )
            .sensoryFeedback(.impact(weight: .light), trigger: isArmed) { _, armed in armed }
    }

    /// UIScrollView's rubber band: the further pulled, the less it gives, never past `limit`.
    private static func rubberBand(_ x: CGFloat, limit: CGFloat) -> CGFloat {
        limit * (1 - 1 / (x * 0.55 / limit + 1))
    }
}
