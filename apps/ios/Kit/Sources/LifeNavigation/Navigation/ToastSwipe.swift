import CoreGraphics

/// A finger on a toast: where the toast goes with it, and whether letting go sends it away.
public enum ToastSwipe {
    /// Up or sideways a toast follows the finger point for point; pulled down it gives less and less.
    public static func offset(of drag: CGSize) -> CGSize {
        CGSize(width: drag.width, height: drag.height > 0 ? resisted(drag.height) : drag.height)
    }

    /// Where a toast let go at `predicted` (the finger's momentum included) flies to: up or to a side, whichever the
    /// finger moved most. Nil: it goes back to its place.
    public static func exit(to predicted: CGSize, isTransient: Bool = true) -> CGSize? {
        if abs(predicted.width) > abs(predicted.height) {
            guard abs(predicted.width) > sidewaysLeast else { return nil }
            return CGSize(width: predicted.width > 0 ? sidewaysOut : -sidewaysOut, height: 0)
        }
        return isTransient && predicted.height < -upLeast ? CGSize(width: 0, height: -upOut) : nil
    }

    /// Whether a swipe exit returned by `exit(to:)` is an upward dismissal.
    public static func isUp(_ exit: CGSize) -> Bool { exit.height < 0 && exit.width == 0 }

    /// The finger's `velocity` along the way from `offset` to `end`, in whole ways per second, as a spring takes it:
    /// below zero when the finger was still moving away.
    public static func speed(of velocity: CGSize, from offset: CGSize, to end: CGSize) -> Double {
        let way = CGSize(width: end.width - offset.width, height: end.height - offset.height)
        let squared = way.width * way.width + way.height * way.height
        return squared < 1 ? 0 : (velocity.width * way.width + velocity.height * way.height) / squared
    }

    private static let sidewaysLeast: CGFloat = 110
    private static let sidewaysOut: CGFloat = 480
    private static let upLeast: CGFloat = 36
    private static let upOut: CGFloat = 320
    private static let mostPulled: CGFloat = 60

    /// UIKit's rubber band: the first points follow at about half the finger's way, never past `mostPulled`.
    private static func resisted(_ distance: CGFloat) -> CGFloat {
        mostPulled * (1 - 1 / (distance * 0.55 / mostPulled + 1))
    }
}
