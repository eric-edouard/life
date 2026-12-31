import LifeUI
import LifeWire
import SwiftUI

/// Life's answer in its expanded notification, drawn as in the chat (`AnswerView`) from what the notification kept
/// (`ThreadNotification.answerKey`). What needs the app's own stores (cards, pictures, settings) is one line that says
/// what is there and opens this exchange in Life. One question's answers are the notification's buttons; several are
/// read here and answered in Life.
struct NotificationAnswerView: View {
    let answer: String
    /// Its question's answers are the notification's buttons.
    let hasButtons: Bool
    /// Opens the exchange, as a tap on the notification does.
    let openLife: () -> Void
    @Environment(\.designCatalog) private var catalog
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
            ForEach(Array(AnswerPart.parts(of: answer).enumerated()), id: \.offset) { _, part in
                switch part {
                case .markdown(let text): MarkdownView(text: text, isAnswer: true)
                case .block(let block): draw(block)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func draw(_ block: LifeBlock) -> some View {
        switch block {
        case .contact(let contacts):
            ContactBlock(contacts: contacts, onCall: { openURL($0) })
        case .links(let links):
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(Array(links.enumerated()), id: \.offset) { _, link in
                    let heading = link.title ?? link.url.host() ?? link.url.absoluteString
                    let detail = [link.keyFact, link.line].compactMap(\.self).joined(separator: " · ")
                    Link(destination: link.url) {
                        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                Text(heading).font(.threadBody).foregroundStyle(Palette.ai)
                                if !detail.isEmpty {
                                    Text(detail).font(.line).foregroundStyle(Palette.muted)
                                }
                            }
                            .fixedSize(horizontal: false, vertical: true)
                            Glyph(.open, size: Metrics.Chat.badge).foregroundStyle(Palette.ai)
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: Metrics.tapTarget, alignment: .leading)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                }
            }
        case .place(let place):
            // Apple Maps, or its web page: always there, whatever the phone has.
            if let url = MapsApp.apple.url(for: place) {
                Link(destination: url) { PlaceBlock(linking: place.name, address: place.address) }
                    .accessibilityHint("Opens Apple Maps")
            }
        case .visual(let visual): MarkdownView(text: visual.fallback, isAnswer: true)
        case .questions(let questions):
            ForEach(Array(questions.enumerated()), id: \.offset) { _, question in
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    if let words = question.question ?? question.name {
                        Text(words).font(.threadStrong).foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    // Buttons hold the answers alone: what each means is still read here.
                    if !hasButtons || question.answers.contains(where: { $0.why != nil }) {
                        rows(question.answers.map { ($0.answer, $0.why) })
                    }
                }
            }
            if !hasButtons {
                inLife("Answer in Life")
            } else if questions.first?.answers.count == 4 {
                // Four answers leave Reply… no button.
                inLife("In Life: your own words")
            }
        case .files(let files): inLife(files.count == 1 ? "\(files[0].name) in Life" : "\(files.count) files in Life")
        case .items(let refs): inLife(refs.count == 1 ? "See it in Life" : "See all \(refs.count) in Life")
        case .pictures(let refs): inLife(refs.count == 1 ? "1 picture in Life" : "\(refs.count) pictures in Life")
        case .settings: inLife("Settings in Life")
        }
    }

    /// Names or answers to read, each over its own line.
    private func rows(_ rows: [(title: String, line: String?)]) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    Text("•").font(.threadBody).foregroundStyle(Palette.muted).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(row.title).font(.threadBody).foregroundStyle(Palette.fg)
                        if let line = row.line { Text(line).font(.line).foregroundStyle(Palette.muted) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func inLife(_ words: String) -> some View {
        Button(action: openLife) {
            HStack(spacing: Metrics.Spacing.xs) {
                Text(words).font(.threadBody)
                Glyph(.open, size: Metrics.Chat.badge).accessibilityHidden(true)
            }
            .foregroundStyle(Palette.ai)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens Life")
    }
}
