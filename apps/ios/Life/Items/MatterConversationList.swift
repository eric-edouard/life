import LifeWire
import LifeUI
import SwiftUI

struct MatterConversationList: View {
    let entries: [Matter.Told]
    let formatTime: (Date) -> String

    var body: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
            ForEach(entries.indices, id: \.self) { i in
                let entry = entries[i]
                VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
                    Text(entry.words)
                        .font(.body15)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, Metrics.Spacing.m)
                        .padding(.vertical, Metrics.Spacing.s)
                        .card(Palette.paper)
                    let tag = entry.kind == "redraft" ? "Redraft · \(formatTime(entry.at))" : formatTime(entry.at)
                    Text(tag)
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }
}
