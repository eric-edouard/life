import LifeReadState
import LifeWire
import ContextMarkdown
import LifeUI
import SwiftUI

struct FetchedLinkBody: View {
    let read: LifeLinkRead
    var paragraph: TypeStep = .body15
    @Environment(\.openURL) private var openURL

    var body: some View {
        switch read {
        case .person(let name, let line):
            Text(verbatim: [name, line].compactMap { $0 }.joined(separator: "\n"))
                .font(paragraph)
                .foregroundStyle(Palette.fg)
        case .entries(let entries, let empty, let next):
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                if entries.isEmpty {
                    Text(empty)
                        .font(paragraph)
                        .foregroundStyle(Palette.muted)
                } else {
                    ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            if let heading = entry.heading {
                                Text(verbatim: heading)
                                    .font(paragraph)
                                    .fontWeight(.semibold)
                                    .foregroundStyle(Palette.fg)
                            }
                            Text(verbatim: entry.body)
                                .font(paragraph)
                                .foregroundStyle(Palette.fg)
                        }
                    }
                }
                if let next {
                    if let ref = next.ref, let url = URL.lifeOpen(ref) {
                        Button(next.label) { openURL(url) }
                            .buttonStyle(.pill(.quiet))
                    } else {
                        Text(next.label)
                            .font(paragraph)
                            .foregroundStyle(Palette.muted)
                    }
                }
            }
        case .text(let text):
            MarkdownView(text: text, paragraph: paragraph, tone: Palette.fg)
        }
    }
}
