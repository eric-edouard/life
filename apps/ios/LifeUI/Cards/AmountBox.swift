import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct AmountBox: View {
    public let text: String
    /// The figure to paste in his bank app ("29606.50"); nil: nothing to copy.
    public var copy: String?
    public var isBoxed: Bool = true
    public init(text: String, copy: String? = nil, isBoxed: Bool = true) {
        (self.text, self.copy, self.isBoxed) = (text, copy, isBoxed)
    }

    public var body: some View {
        if isBoxed {
            amountRow
                .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.m)
                .frame(maxWidth: .infinity)
                .overlay(alignment: .trailing) { copyButton.padding(.trailing, Metrics.Spacing.s) }
                .cardGlass()
        } else {
            HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                amountRow
                Spacer(minLength: 0)
                copyButton
            }
        }
    }

    private var amountRow: some View {
        // "240 EUR": the number large, its currency small beside it, the copy mark at the end.
        let parts: [String] = text.split(separator: " ", maxSplits: 1).map(String.init)
        return HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
            Text(parts.first ?? text).font(.header)
            if parts.count > 1 { Text(parts[1]).font(.line).foregroundStyle(Palette.muted) }
        }
    }

    @ViewBuilder private var copyButton: some View {
        if let copy { CopyButton(text: copy, label: "Copy the amount") }
    }
}
