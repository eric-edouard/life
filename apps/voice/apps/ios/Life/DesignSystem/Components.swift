import LifeUI
import SwiftUI

enum DurationText {
    /// "58m" (narrow), "58 minutes" (wide).
    static func string(_ duration: Duration, width: Duration.UnitsFormatStyle.UnitWidth) -> String {
        let units: Set<Duration.UnitsFormatStyle.Unit> = duration < .seconds(60) ? [.seconds] : [.hours, .minutes]
        return duration.formatted(.units(allowed: units, width: width))
    }
}

extension View {
    /// The card surface: `surface1`, no edge. Content sits on cards; glass stays for the controls.
    func card(radius: CGFloat = Metrics.Radius.block) -> some View {
        background(Palette.card, in: .rect(cornerRadius: radius))
    }
}
