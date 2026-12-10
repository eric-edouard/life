import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct ChatListSkeleton: View {
    /// Each row's title and preview bar, as a share of the text column: 6 rows fit above the tab bar on any iPhone.
    private static let rows: [(title: CGFloat, preview: CGFloat)] = [
        (0.42, 0.86), (0.58, 0.64), (0.34, 0.92), (0.5, 0.72), (0.38, 0.8), (0.54, 0.6),
    ]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isDim = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ForEach(Array(Self.rows.enumerated()), id: \.offset) { _, row in
                shapes(row).foregroundStyle(Palette.tint).padding(.vertical, Metrics.Spacing.s)
            }
        }
        .opacity(isDim && !reduceMotion ? 0.6 : 1)
        .animation(reduceMotion ? nil : Motion.breath, value: isDim)
        .onAppear { isDim = true }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading your chats")
    }

    private func shapes(_ row: (title: CGFloat, preview: CGFloat)) -> some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            Circle().frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace)
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                bar(row.title)
                bar(row.preview)
            }
            .padding(.top, Metrics.Spacing.xs)
        }
    }

    private func bar(_ share: CGFloat) -> some View {
        Capsule().frame(height: Metrics.Spacing.m)
            .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in width * share * 0.7 }
    }
}
