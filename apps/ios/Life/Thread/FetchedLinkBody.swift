import LifeNavigation
import LifeWire
import LifeUI
import ServerAPI
import SwiftUI

/// What `fetch` gave for a `life:` link, unfolded in the thread or on its page; a recorded turn or conversation
/// (`RecordingRef`) plays above it (`RecordingPlayer`).
struct FetchedLinkBody: View {
    let read: LifeLinkRead
    /// The link's ref, for what it plays.
    internal var ref: String?
    var paragraph: TypeStep = .body15
    /// Explicit opt-in for isolated WebKit execution on `visual:` refs; non-chat/fallback consumers stay `false`.
    var allowsVisual = false
    @Environment(\.openURL) private var openURL
    @State private var hasTurnPlayer = false
    @State private var showAllTurns = false

    private static let previewTurnLimit = 12

    var body: some View {
        if let recording = ref.flatMap(RecordingRef.init), !read.isMissing {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                RecordingPlayer(recording: recording) { hasTurnPlayer = $0 }
                if !hasTurnPlayer {
                    recordingWords
                }
            }
        } else {
            words
        }
    }

    /// Clean per-turn transcript for a cited recording when `fetch` returns model-formatted text (#3481).
    @ViewBuilder private var recordingWords: some View {
        if case .text(let raw) = read {
            let turns = RecordingTranscriptFormat.turns(from: raw)
            if !turns.isEmpty {
                let shown = showAllTurns ? turns : Array(turns.prefix(Self.previewTurnLimit))
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    ForEach(Array(shown.enumerated()), id: \.offset) { _, turn in
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            let meta = [turn.time, turn.speaker].compactMap { $0 }.joined(separator: " · ")
                            if !meta.isEmpty {
                                Text(verbatim: meta)
                                    .font(.meta)
                                    .foregroundStyle(Palette.muted)
                            }
                            Text(verbatim: turn.text)
                                .font(paragraph)
                                .foregroundStyle(Palette.fg)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    if !showAllTurns, turns.count > Self.previewTurnLimit {
                        Button("Show all \(turns.count) lines") { showAllTurns = true }
                            .buttonStyle(.pill(.quiet))
                    }
                }
            }
        } else {
            words
        }
    }

    @ViewBuilder private var words: some View {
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
        case .visual(let visual):
            if RichVisualWebKit.shouldRenderVisual(
                allowsVisual: allowsVisual && (ref?.hasPrefix("visual:") == true),
                failed: false
            ) {
                RichVisualView(visual: visual)
            } else {
                Text(visual.fallback)
                    .font(paragraph)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        case .text(let text):
            MarkdownView(text: text, paragraph: paragraph, tone: Palette.fg)
        }
    }
}
