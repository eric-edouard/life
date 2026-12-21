import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

/// What Life says: its Markdown (headings, lists, quotes, code, tables) and, between, its own semantic blocks.
struct AnswerView: View {
    let parts: [AnswerPart]
    let actions: BlockActions
    /// It just landed: its parts arrive one after another, each from blur.
    var arrives = false
    /// Only explicit live-chat/preview consumers execute `visual` blocks; others render `visual.fallback`.
    var allowsVisual = false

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
                        if let ref = unfolded[i] {
                            LinkUnfold(ref: ref, allowsVisual: allowsVisual).id(ref).transition(Motion.appears)
                        }
                    case .block(.timeline(let timeline)):
                        // A row's ref opens through the same router as a link in the words; only here, so other
                        // blocks keep the openURL they had.
                        BlockView(block: .timeline(timeline), actions: actions)
                            .environment(\.openURL, OpenURLAction { handleLink($0, in: i) })
                        if let ref = unfolded[i] {
                            LinkUnfold(ref: ref, allowsVisual: allowsVisual).id(ref).transition(Motion.appears)
                        }
                    case .block(.visual(let visual)):
                        if RichVisualWebKit.shouldRenderVisual(allowsVisual: allowsVisual, failed: false) {
                            BlockView(block: .visual(visual), actions: actions)
                                .environment(\.openURL, OpenURLAction { handleLink($0, in: i) })
                            if let ref = unfolded[i] {
                                LinkUnfold(ref: ref, allowsVisual: allowsVisual).id(ref).transition(Motion.appears)
                            }
                        } else {
                            MarkdownView(text: visual.fallback, isAnswer: true)
                                .environment(\.openURL, OpenURLAction { handleLink($0, in: i) })
                        }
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
        if LifeRefPage.opensFullScreenFromAnswer(ref, hasHeldAsk: life?.cards.ask(ref) != nil) {
            openURL(url)
            return .handled
        }
        Motion.animate { unfolded[part] = unfolded[part] == ref ? nil : ref }
        return .handled
    }
}

/// Life's stored reading of someone or a matter (its situation), drawn as Ask Life's answers are.

/// Renders a fetched `life:` link (`LifeLinkRead`); shared by inline `LinkUnfold` and full-screen `CardFullScreenView`.

/// Compact inline preview for a non-matter, non-person, non-ask `life:` link.
