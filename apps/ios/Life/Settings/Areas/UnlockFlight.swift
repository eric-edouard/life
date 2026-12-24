import LifeUI
import SwiftUI

/// Where the key leaves from and where it goes: the Unlock key's mark and the drawn laptop.
struct UnlockFlightAnchors: PreferenceKey {
    struct Value: Equatable {
        var key: Anchor<CGRect>?
        var laptop: Anchor<CGRect>?
    }

    static let defaultValue = Value()

    static func reduce(value: inout Value, nextValue: () -> Value) {
        let next = nextValue()
        value.key = next.key ?? value.key
        value.laptop = next.laptop ?? value.laptop
    }
}

/// The key between the Unlock button (`progress` 0) and the computer's lock (1), along the drawing's way (`ulWay`): it
/// grows, turns upright and goes into the keyhole. Coming home after a refused password it has lost its teeth.
struct UnlockFlyingKey: View, Animatable {
    /// One frame of the way, in the laptop's own units.
    private struct Frame {
        let at: CGPoint
        let scale: Double
        let degrees: Double
        let opacity: Double
        let progress: Double
    }

    var progress: Double
    var teeth: Double
    let key: CGRect
    let laptop: CGRect

    var animatableData: AnimatablePair<Double, Double> {
        get { AnimatablePair(progress, teeth) }
        set { (progress, teeth) = (newValue.first, newValue.second) }
    }

    var body: some View {
        Canvas { context, _ in
            let unit = laptop.width / LaptopPicture.box.width
            let now = frame(unit: unit)
            context.opacity = now.opacity
            context.translateBy(x: laptop.minX + now.at.x * unit, y: laptop.minY + now.at.y * unit)
            context.rotate(by: .degrees(now.degrees))
            context.scaleBy(x: now.scale * unit, y: now.scale * unit)
            let style = StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round)
            var shaft = Path(ellipseIn: CGRect(x: -6.1, y: -2.4, width: 4.8, height: 4.8))
            shaft.move(to: CGPoint(x: -1.3, y: 0))
            shaft.addLine(to: CGPoint(x: 6, y: 0))
            context.stroke(shaft, with: .color(Palette.fg), style: style)
            var bits = Path()
            for (x, height) in [(6.0, 2.8), (3.3, 2.1)] {
                bits.move(to: CGPoint(x: x, y: 0))
                bits.addLine(to: CGPoint(x: x, y: height))
            }
            context.opacity = now.opacity * teeth
            context.translateBy(x: 0, y: (1 - teeth) * 5)
            context.stroke(bits, with: .color(Palette.fg), style: style)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func frame(unit: Double) -> Frame {
        let start = CGPoint(x: (key.midX - laptop.minX) / unit, y: (key.midY - laptop.minY) / unit)
        let way = [
            Frame(at: start, scale: 1, degrees: 0, opacity: 1, progress: 0),
            Frame(
                at: CGPoint(x: start.x + (100 - start.x) * 0.35, y: start.y + (94 - start.y) * 0.55), scale: 2.4,
                degrees: -70, opacity: 1, progress: 0.5),
            Frame(at: CGPoint(x: 100, y: 86), scale: 2.2, degrees: -90, opacity: 1, progress: 0.82),
            Frame(at: CGPoint(x: 100, y: 66), scale: 0.7, degrees: -90, opacity: 0, progress: 1),
        ]
        let after = way.firstIndex { $0.progress >= progress } ?? way.count - 1
        let from = way[max(after - 1, 0)]
        let to = way[after]
        let part = to.progress > from.progress ? (progress - from.progress) / (to.progress - from.progress) : 0
        func mix(_ a: Double, _ b: Double) -> Double { a + (b - a) * part }
        return Frame(
            at: CGPoint(x: mix(from.at.x, to.at.x), y: mix(from.at.y, to.at.y)), scale: mix(from.scale, to.scale),
            degrees: mix(from.degrees, to.degrees), opacity: mix(from.opacity, to.opacity), progress: progress)
    }
}
