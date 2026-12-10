import ContextMarkdown
import LifeConnector
import LifeUI
import SwiftUI

/// What Life says: its Markdown (headings, lists, quotes, code, tables) and, between, its own semantic blocks.
struct AnswerView: View {
    let parts: [AnswerPart]
    let actions: BlockActions
    /// It just landed: its parts arrive one after another, each from blur.
    var arrives = false

    @Environment(\.designCatalog) private var catalog
    @Environment(\.openURL) private var openURL
    @Environment(LifeStore.self) private var life: LifeStore?
    /// An unrecognized `life:` link tapped in a part unfolds as plain text under it.
    @State private var unfolded: [Int: String] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
            ForEach(Array(parts.enumerated()), id: \.offset) { i, part in
                Group {
                    switch part {
                    case .markdown(let text):
                        MarkdownView(text: text, isAnswer: true)
                            .environment(\.openURL, OpenURLAction { handleLink($0, in: i) })
                        if let ref = unfolded[i] { LinkUnfold(ref: ref).id(ref).transition(Motion.appears) }
                    case .block(let block): BlockView(block: block, actions: actions)
                    }
                }
                .arrives(after: arrives ? i : nil)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Routes asks, matters, and people straight to `RootView` (full-screen views); any other `life:` link unfolds as
    /// compact text under its paragraph.
    private func handleLink(_ url: URL, in part: Int) -> OpenURLAction.Result {
        guard let ref = URL.lifeRef(url) else {
            openURL(url)
            return .handled
        }
        // Resolve destination once: whole matters, profiles, held asks, and card refs (`dec_…`, even before
        // the thread refresh lands) open full-screen; evidence unfolds inline.
        if LifeRefPage.opensFullScreenFromAnswer(ref, hasHeldAsk: life?.asks.ask(ref) != nil) {
            openURL(url)
            return .handled
        }
        Motion.animate { unfolded[part] = unfolded[part] == ref ? nil : ref }
        return .handled
    }
}

/// Life's stored reading of someone or a matter (its situation), drawn as Ask Life's answers are.
struct SituationView: View {
    let parts: [SituationPart]

    var body: some View {
        if !parts.isEmpty {
            AnswerView(parts: AnswerPart.parts(of: SituationPart.markdown(of: parts)), actions: BlockActions())
        }
    }
}

/// Renders a fetched `life:` link (`LifeLinkRead`); shared by inline `LinkUnfold` and full-screen `CardFullScreenView`.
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

/// Compact inline preview for a non-matter, non-person, non-ask `life:` link.
struct LinkUnfold: View {
    let ref: String
    @Environment(LifeStore.self) private var life

    private var read: ReadState<LifeLinkRead> { life.links[ref] ?? ReadState() }

    var body: some View {
        Group {
            if let value = read.value {
                FetchedLinkBody(read: value)
            } else if read.phase == .unreachable {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text("Can’t reach your computer")
                        .font(.body15)
                        .foregroundStyle(Palette.muted)
                    Button(PhoneCopy.tryAgain) { Task { await load() } }
                        .buttonStyle(.pill(.quiet))
                }
            } else if case .failed(let message) = read.phase {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(message)
                        .font(.body15)
                        .foregroundStyle(Palette.muted)
                    Button(PhoneCopy.tryAgain) { Task { await load() } }
                        .buttonStyle(.pill(.quiet))
                }
            } else {
                Spinner().frame(maxWidth: .infinity)
            }
        }
        .task(id: ref) {
            await load()
        }
        .onChange(of: life.isOutOfReach) { wasOut, isOut in
            if wasOut && !isOut && read.isUnreachable {
                Task { await load() }
            }
        }
    }

    private func load() async {
        await life.fetch(ref)
    }
}
