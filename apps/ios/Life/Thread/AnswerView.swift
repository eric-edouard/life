import LifeNavigation
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// What Life says: its Markdown (headings, lists, quotes, code, tables) and, between, its own semantic blocks.
/// Renders both live-streaming parts and settled answers through one stable slot tree so visuals never remount.
struct AnswerView: View {
    enum Item: Equatable {
        case markdown(String, isLive: Bool = false)
        /// Unified visual slot (`.loading` → `.ready(Visual)`) so SwiftUI keeps one `RichVisualView` identity across
        /// streaming, WebKit warm-up, and turn settlement. `isCurrentGeneration` scopes `"visual-0"` ordinals to the
        /// active answer generation so a superseded pre-tool visual never shifts a later visual's identity on settle.
        case visual(VisualSlotState, isCurrentGeneration: Bool = true)
        case block(LifeBlock)

        static func from(_ part: AnswerPart) -> Self {
            switch part {
            case .markdown(let text): .markdown(text, isLive: false)
            case .block(.visual(let visual)): .visual(.ready(visual), isCurrentGeneration: true)
            case .block(let block): .block(block)
            }
        }
    }

    let items: [Item]
    let actions: BlockActions
    /// It just landed: its parts arrive one after another, each from blur.
    var arrives = false
    /// Only explicit live-chat/preview consumers execute `visual` blocks; others render `visual.fallback`.
    var allowsVisual = false

    init(items: [Item], actions: BlockActions, arrives: Bool = false, allowsVisual: Bool = false) {
        self.items = items
        self.actions = actions
        self.arrives = arrives
        self.allowsVisual = allowsVisual
    }

    init(parts: [AnswerPart], actions: BlockActions, arrives: Bool = false, allowsVisual: Bool = false) {
        self.items = parts.map(Item.from)
        self.actions = actions
        self.arrives = arrives
        self.allowsVisual = allowsVisual
    }

    @Environment(\.designCatalog) private var catalog
    @Environment(\.openURL) private var openURL
    @Environment(LifeStore.self) private var life: LifeStore?
    /// An unrecognized `life:` link tapped in a part unfolds as plain text under it.
    @State private var unfolded: [Int: String] = [:]

    private struct IdentifiedItem: Identifiable {
        let id: String
        let offset: Int
        let item: Item
    }

    /// Assigns stable IDs keyed by current-generation visual ordinal (`"visual-0"`, `"visual-1"`, ...) so a visual
    /// preserves the exact same `RichVisualView` + `WKWebView` identity across `.loading` → `.ready` → settled even
    /// when earlier pre-tool-call prose or visuals are discarded on settlement.
    private var identifiedItems: [IdentifiedItem] {
        var visualOrdinal = 0
        return items.enumerated().map { offset, item in
            let isVisual: Bool
            let isCurrentGeneration: Bool
            if case .visual(_, let current) = item {
                isVisual = true
                isCurrentGeneration = current
            } else {
                isVisual = false
                isCurrentGeneration = true
            }
            let id = LiveAnswer.slotID(
                offset: offset,
                isVisual: isVisual,
                isCurrentGeneration: isCurrentGeneration,
                currentVisualOrdinal: &visualOrdinal
            )
            return IdentifiedItem(id: id, offset: offset, item: item)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
            ForEach(identifiedItems) { entry in
                let i = entry.offset
                let item = entry.item
                Group {
                    switch item {
                    case .markdown(let text, let isLive):
                        if isLive && !text.contains("```") && !text.contains("\n|") {
                            LiveWords(text)
                                .font(.threadBody)
                                .foregroundStyle(Palette.fg)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .disabled(true)
                                .allowsHitTesting(false)
                        } else {
                            MarkdownView(text: text, isAnswer: true)
                                .environment(\.openURL, OpenURLAction { handleLink($0, in: i) })
                                .disabled(isLive)
                                .allowsHitTesting(!isLive)
                        }
                        if !isLive, let ref = unfolded[i] {
                            LinkUnfold(ref: ref, allowsVisual: allowsVisual).id(ref).transition(Motion.appears)
                        }
                    case .visual(let slotState, _):
                        if RichVisualWebKit.shouldRenderVisual(allowsVisual: allowsVisual, failed: false) {
                            RichVisualView(state: slotState)
                                .environment(\.openURL, OpenURLAction { handleLink($0, in: i) })
                                .appears(Motion.fade)
                            if let ref = unfolded[i] {
                                LinkUnfold(ref: ref, allowsVisual: allowsVisual).id(ref).transition(Motion.appears)
                            }
                        } else if let visual = slotState.visual {
                            MarkdownView(text: visual.fallback, isAnswer: true)
                                .environment(\.openURL, OpenURLAction { handleLink($0, in: i) })
                        }
                    case .block(.timeline(let timeline)):
                        // A row's ref opens through the same router as a link in the words; only here, so other
                        // blocks keep the openURL they had.
                        BlockView(block: .timeline(timeline), actions: actions)
                            .environment(\.openURL, OpenURLAction { handleLink($0, in: i) })
                        if let ref = unfolded[i] {
                            LinkUnfold(ref: ref, allowsVisual: allowsVisual).id(ref).transition(Motion.appears)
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
