import LifeUI
import SwiftUI

struct CinematicStageElement: ViewModifier {
    let isPresented: Bool
    let order: Int
    /// `+1` advancing forward, `-1` stepping back.
    let direction: Int

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var verticalOffset: CGFloat {
        guard !reduceMotion, !isPresented else { return 0 }
        return direction >= 0 ? 12 : -12
    }

    private var activeAnimation: Animation {
        if reduceMotion { return Motion.standard }
        return isPresented
            ? Motion.onboardingEnter.delay(Double(order) * 0.055)
            : Motion.onboardingExit.delay(Double(order) * 0.018)
    }

    func body(content: Content) -> some View {
        content
            .opacity(isPresented ? 1 : 0)
            .offset(y: verticalOffset)
            .blur(radius: reduceMotion || isPresented ? 0 : 3)
            .animation(activeAnimation, value: isPresented)
    }
}

extension View {
    func stageElement(isPresented: Bool, order: Int, direction: Int = 1) -> some View {
        modifier(CinematicStageElement(isPresented: isPresented, order: order, direction: direction))
    }
}
