import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct AmountBox: View {
    public let text: String
    /// The figure to paste in his bank app ("29606.50"); nil: nothing to copy.
    public var copy: String?
    public init(text: String, copy: String? = nil) { (self.text, self.copy) = (text, copy) }

    public var body: some View {
        // "240 EUR": the number large, its currency small beside it, the copy mark at the end.
        let parts = text.split(separator: " ", maxSplits: 1).map(String.init)
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
            Text(parts.first ?? text).font(.profileName)
            if parts.count > 1 { Text(parts[1]).font(.line).foregroundStyle(Palette.muted) }
        }
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity)
        .overlay(alignment: .trailing) {
            if let copy { CopyButton(text: copy, label: "Copy the amount").padding(.trailing, Metrics.Spacing.s) }
        }
        .cardGlass()
    }
}
