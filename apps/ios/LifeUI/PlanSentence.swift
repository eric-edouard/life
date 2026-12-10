import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct PlanSentence: View {
    public let steps: [Decision.PlanStep]
    public init(steps: [Decision.PlanStep]) { self.steps = steps }

    public var body: some View {
        Text(steps.map(sentence).joined(separator: " "))
            .font(.body15)
            .foregroundStyle(Palette.fg)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func sentence(_ step: Decision.PlanStep) -> String {
        let text = step.text.prefix(1).lowercased() + step.text.dropFirst()
        let when = step.when.map { ", \($0)" } ?? ""
        return step.by == .owner ? "Your part: \(text)\(when)." : "I \(text)\(when)."
    }
}
