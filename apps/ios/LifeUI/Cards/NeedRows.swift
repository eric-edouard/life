import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct NeedRows: View {
    public let rows: [NeedRow]
    public var isBoxed: Bool = true
    public init(rows: [NeedRow], isBoxed: Bool = true) { (self.rows, self.isBoxed) = (rows, isBoxed) }

    public var body: some View {
        if isBoxed {
            rowsStack
                .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s).frame(
                    maxWidth: .infinity, alignment: .leading
                )
                .cardGlass()
        } else {
            rowsStack.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var rowsStack: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(spacing: Metrics.Spacing.m) {
                    Image(systemName: symbol(row.glyph)).font(.line).foregroundStyle(Palette.muted)
                        .frame(width: Metrics.gutter).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        Text(row.text).font(row.isFigure ? .monoTime : .body15)
                        if let detail = row.detail { Text(detail).font(.meta).foregroundStyle(Palette.muted) }
                    }
                    Spacer(minLength: 0)
                    switch row.action {
                    case .copy(let text, let label)?: CopyButton(text: text, label: label)
                    case .open(let url, let label)?:
                        Link(destination: url) {
                            Glyph(.open, size: 16).foregroundStyle(Palette.muted)
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        }
                        .accessibilityLabel(label)
                    case nil: EmptyView()
                    }
                }
            }
        }
    }

    private func symbol(_ glyph: NeedRow.Glyph) -> String {
        switch glyph {
        case .bank: "building.columns"
        case .card: "creditcard"
        case .person: "person"
        case .amount: "eurosign"
        case .link: "link"
        case .note: "text.alignleft"
        }
    }
}
