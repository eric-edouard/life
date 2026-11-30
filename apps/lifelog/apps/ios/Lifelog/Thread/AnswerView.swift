import ContextMarkdown
import LifeConnector
import SwiftUI

/// What Life says: its Markdown (headings, lists, quotes, code, tables) and, between, its own blocks. What it can't
/// show (an image, HTML) shows as its words. It opens with a headline: an answer of one idea (its words alone) at
/// `idea` and the rest at `header`, else its first paragraph at `profileName` (docs/design/philosophy.md, "The thread").
struct AnswerView: View {
    let parts: [AnswerPart]
    let actions: BlockActions
    /// It just landed: its parts arrive one after another, each from blur.
    var arrives = false

    @Environment(\.answerHeadline) private var smallerHeadline
    @Environment(\.openURL) private var openURL
    @Environment(LifeStore.self) private var life: LifeStore?
    /// A `life:` link tapped in a part, by the part's place: what it names unfolds under it.
    @State private var unfolded: [Int: String] = [:]

    /// An answer of one idea: its words alone.
    static func isOneIdea(_ parts: [AnswerPart]) -> Bool {
        if parts.count == 1, case .markdown = parts[0] { true } else { false }
    }

    private var isOneIdea: Bool { Self.isOneIdea(parts) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ForEach(Array(parts.enumerated()), id: \.offset) { i, part in
                Group {
                    switch part {
                    case .markdown(let text):
                        MarkdownView(
                            text: text, headline: i == 0 ? smallerHeadline ?? (isOneIdea ? .idea : .profileName) : nil,
                            paragraph: isOneIdea ? .header : nil
                        )
                        .environment(\.openURL, OpenURLAction { unfold($0, in: i) })
                        if let ref = unfolded[i] { LinkUnfold(ref: ref).transition(Motion.appears) }
                    case .block(let block): BlockView(block: block, actions: actions)
                    }
                }
                .arrives(after: arrives ? i : nil)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A `life:` link naming neither an ask nor a person unfolds under its part (a second tap folds it); the rest
    /// open as `RootView` opens them.
    private func unfold(_ url: URL, in part: Int) -> OpenURLAction.Result {
        guard let ref = URL.lifeRef(url), !ref.hasPrefix("person:"), life?.ask(ref) == nil else {
            openURL(url)
            return .handled
        }
        Motion.animate { unfolded[part] = unfolded[part] == ref ? nil : ref }
        return .handled
    }
}

extension EnvironmentValues {
    /// Where answers are smaller (earlier turns' pages), their headline's step.
    @Entry var answerHeadline: TypeStep?
}

/// Life's stored reading of someone or a matter (its situation), drawn as Ask Life's answers are. Its blocks act on
/// nothing (`BlockActions()`); nothing shows when there is no reading.
struct SituationView: View {
    let parts: [SituationPart]

    var body: some View {
        if !parts.isEmpty {
            AnswerView(parts: AnswerPart.parts(of: SituationPart.markdown(of: parts)), actions: BlockActions())
        }
    }
}

/// What a `life:` link names that is neither a person nor an ask, unfolded under its sentence: a matter's page, else
/// Life's own text of it.
struct LinkUnfold: View {
    let ref: String
    @Environment(LifeStore.self) private var life
    @State private var read = ReadState<LifeLinkRead>()

    var body: some View {
        Group {
            if ref.hasPrefix(MatterPage.prefix) {
                MatterPage(id: ref)
            } else {
                switch read.value {
                case .person(let name, let line)?: Text([name, line].compactMap { $0 }.joined(separator: "\n"))
                case .text(let text)?: MarkdownView(text: text)
                case nil: Spinner().frame(maxWidth: .infinity)
                }
            }
        }
        .task {
            if !ref.hasPrefix(MatterPage.prefix) { await life.fetch(ref) { read.apply($0) } }
        }
    }
}

/// A matter's page: its name, his open asks on it as live rows (by their question: the matter's name is already its
/// title), and Life's reading of it; until the night writes one, its goal.
private struct MatterPage: View {
    /// A matter's id starts with it (`MatterId`, `records/matter.ts`).
    static let prefix = "matter_"
    let id: String
    @Environment(LifeStore.self) private var life
    @State private var read = ReadState<Matter>()

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let matter = read.value {
                Text(matter.row.name).font(.profileName)
                ItemsBlock(refs: matter.checks.map(\.ref), isOnTheirMatter: true)
                if matter.situation.isEmpty, let goal = matter.row.goal?.text {
                    Text(goal)
                } else {
                    SituationView(parts: matter.situation)
                }
            } else if case .failed = read.phase {
                NoticeBlock(title: "Life didn't open it.")
            } else {
                Spinner().frame(maxWidth: .infinity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { await life.readMatter(id) { read.apply($0) } }
    }
}
