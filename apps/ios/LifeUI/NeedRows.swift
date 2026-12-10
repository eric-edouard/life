import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct NeedRows: View {
    public let rows: [NeedRow]
    public init(rows: [NeedRow]) { self.rows = rows }

    public var body: some View {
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
        .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s).frame(
            maxWidth: .infinity, alignment: .leading
        )
        .cardGlass()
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
