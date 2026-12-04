import ContextMarkdown
import LifeConnector
import SwiftUI

/// What Life says: its Markdown (headings, lists, quotes, code, tables) and, between, its own blocks. What it can't
/// show (an image, HTML) shows as its words.
struct AnswerView: View {
    let parts: [AnswerPart]
    let actions: BlockActions
    /// It just landed: its parts arrive one after another, each from blur.
    var arrives = false

    @Environment(\.designCatalog) private var catalog
    @Environment(\.openURL) private var openURL
    @Environment(LifeStore.self) private var life: LifeStore?
    /// A `life:` link tapped in a part, by the part's place: what it names unfolds under it.
    @State private var unfolded: [Int: String] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
            ForEach(Array(parts.enumerated()), id: \.offset) { i, part in
                Group {
                    switch part {
                    case .markdown(let text):
                        MarkdownView(text: text, isAnswer: true)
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

/// A matter's page, its conversation: its name, who moves next (his "I'm handling it" or Life) with the one tap that
/// changes it, his open asks on it as live rows (by their question: the matter's name is already its title), his words
/// told on it, and Life's reading of it; until the night writes one, its goal. "Tell Life" here speaks to its worker.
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
                if matter.row.status != .done { hold(matter) }
                ItemsBlock(refs: matter.checks.map(\.ref), isOnTheirMatter: true)
                ForEach(matter.told.indices, id: \.self) { i in
                    Text(matter.told[i].words).font(.line).foregroundStyle(Palette.muted)
                }
                if matter.situation.isEmpty, let goal = matter.row.goal?.text {
                    Text(goal)
                } else {
                    SituationView(parts: matter.situation)
                }
                if matter.holder != nil {
                    TellLifePill(
                        tell: .init(
                            phase: life.telling?.ref == id ? .armed : .idle, id: AID.askTell(id),
                            tap: { life.telling = .init(ref: id, title: matter.row.name, matter: id) }))
                }
            } else if case .failed = read.phase {
                NoticeBlock(title: "Life didn't open it.")
            } else {
                Spinner().frame(maxWidth: .infinity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { await reread() }
    }

    /// Who moves next on an open matter, and his tap that changes it: "I'm handling it" while Life holds it, "Hand
    /// back" while he does; off while Life is out of reach, and why not under it when Life refused.
    private func hold(_ matter: Matter) -> some View {
        let isHis = matter.ownerHoldsSince != nil
        let state = life.state(of: .matterHolder(id))
        return VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            holdRow(isHis: isHis, busy: state.isRunning)
            if case .failed(let failure, _) = state {
                Text(failure.reason).font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func holdRow(isHis: Bool, busy: Bool) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            Text(isHis ? "You're handling it" : "Life moves next").font(.line).foregroundStyle(Palette.muted)
            Spacer(minLength: 0)
            Button(isHis ? "Hand back" : "I'm handling it") {
                Task {
                    await life.holdMatter(id, isHis: !isHis)
                    await reread()
                }
            }
            .buttonStyle(.pill(.quiet, size: .row, isBusy: busy))
            .disabled(life.isOutOfReach || busy)
            .identified(AID.matterHold(id))
        }
    }

    private func reread() async { await life.readMatter(id) { read.apply($0) } }
}
