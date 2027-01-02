import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct EventBox: View {
    public let rows: [NeedRow]
    public init(rows: [NeedRow]) { self.rows = rows }

    public var body: some View {
        // The need's rows: its title and time, its place, then "Reminders: 1 h before, at 17:30".
        let reminders =
            rows.first { $0.text.hasPrefix("Reminders: ") }
            .map { $0.text.dropFirst("Reminders: ".count).components(separatedBy: ", ") } ?? []
        // Every fact once: a line another line already says (the place in the time line) is not drawn again, and the
        // title carries no raw date.
        let lines = rows.filter { !$0.text.hasPrefix("Reminders: ") }
        let rest = lines.enumerated().filter { i, row in !lines[..<i].contains { $0.text.contains(row.text) } }
            .map { i, row in i == 0 ? NeedRow(glyph: row.glyph, text: row.text.withoutRawDate) : row }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(rest.enumerated()), id: \.offset) { index, row in
                Text(row.text).font(index == 0 ? .rowTitle : .line).foregroundStyle(
                    index == 0 ? Palette.fg : Palette.muted)
            }
            if !reminders.isEmpty {
                FlowLayout(spacing: Metrics.Spacing.s) {
                    ForEach(reminders, id: \.self) { lead in
                        Label(lead, systemImage: "bell").font(.meta).foregroundStyle(Palette.muted)
                            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
                            .pillFill(Palette.tint)
                    }
                }
            }
        }
        .padding(Metrics.Spacing.m).frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }
}
