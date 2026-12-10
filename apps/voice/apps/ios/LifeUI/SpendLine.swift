import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct SpendLine: View {
    public let line: String
    public init(line: String) { self.line = line }

    public var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Image(systemName: "magnifyingglass").font(.line).foregroundStyle(Palette.muted).accessibilityHidden(true)
            Text(line).font(.body15)
        }
        .padding(Metrics.Spacing.m).frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }
}
