import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct PlanSentence: View {
    public let steps: [RequestForOwner.PlanStep]
    public init(steps: [RequestForOwner.PlanStep]) { self.steps = steps }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                Text(sentence(step))
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func sentence(_ step: RequestForOwner.PlanStep) -> String {
        let trimmed: String = step.text.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"[.\s]+$"#, with: "", options: .regularExpression)
        let text: String = trimmed.prefix(1).lowercased() + trimmed.dropFirst()
        let whenText: String? = step.when?.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"[.\s]+$"#, with: "", options: .regularExpression)
        let when: String =
            whenText.flatMap { $0.isEmpty ? nil : ", \($0.prefix(1).lowercased() + $0.dropFirst())" } ?? ""
        return step.by == .owner ? "Your part: \(text)\(when)." : "I \(text)\(when)."
    }
}
