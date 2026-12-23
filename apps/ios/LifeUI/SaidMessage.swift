import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct SaidMessage: View {
    public let text: String
    public let line: String?
    public init(text: String, line: String?) { (self.text, self.line) = (text, line) }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(text).font(.body15).foregroundStyle(Palette.fg).textSelection(.enabled)
                MessageTranslation(text: text)
            }
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
            .card(Palette.tint)
            if let line {
                Text(line).font(.line).foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
