import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Mac Settings home scaffold: places the original computer overview (`SettingsTopFlow`) in a full-width slot
/// outside the 760 pt reading column. When Activity opens (`isOverviewFullPane`), the web view fills the visible
/// pane and scrolls itself while Life's blocks below hide.
struct SettingsHomeScaffold<Content: View>: View {
    let title: String
    var titleFont = TypeStep.settingsTitle
    var question: String?
    var bar: String?
    var ask: SettingsAsk?
    @ViewBuilder let content: Content

    @State private var isOverviewFullPane = false
    @State private var scrollToTopTrigger = 0
    @State private var visiblePaneHeight: CGFloat = 760
    @State private var askWords = ""
    @State private var resultsDismissed = false
    @FocusState private var isAsking: Bool
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(LifeThread.self) private var thread: LifeThread?

    var body: some View {
        let typed = askWords.trimmingCharacters(in: .whitespacesAndNewlines)
        let found =
            ask?.findsSettings == true && !typed.isEmpty
            ? SettingsFind.matches(typed, in: settings?.value, pendantState: onboarding?.pendantState) : []
        let panel: SettingsAskPanel =
            ask == nil || resultsDismissed
            ? .hidden : .current(isFocused: isAsking, text: typed, hasMatches: !found.isEmpty)

        ZStack {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        SettingsTopFlow(
                            isFullPane: $isOverviewFullPane,
                            fullPaneHeight: visiblePaneHeight
                        ) {
                            scrollToTopTrigger += 1
                        }
                        .id("settings-overview-top")
                        if !isOverviewFullPane {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                                if !title.isEmpty || question != nil {
                                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                        if !title.isEmpty {
                                            Text(title).font(titleFont).foregroundStyle(Palette.fg)
                                                .fixedSize(horizontal: false, vertical: true)
                                                .accessibilityAddTraits(.isHeader)
                                        }
                                        if let question {
                                            Text(question).font(.titleLight).foregroundStyle(Palette.muted)
                                                .fixedSize(horizontal: false, vertical: true)
                                        }
                                    }
                                    .padding(.bottom, Metrics.Spacing.l)
                                }
                                content
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, Metrics.gutter)
                            .padding(.bottom, Metrics.Spacing.xl)
                            .readingWidth()
                        }
                    }
                }
                .scrollDisabled(isOverviewFullPane)
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.height
                } action: { height in
                    if height > 0, abs(visiblePaneHeight - height) > 1 {
                        visiblePaneHeight = height
                    }
                }
                .onChange(of: isOverviewFullPane) { _, isFull in
                    if isFull {
                        proxy.scrollTo("settings-overview-top", anchor: .top)
                    }
                }
                .onChange(of: scrollToTopTrigger) { _, _ in
                    withAnimation(Motion.standard) {
                        proxy.scrollTo("settings-overview-top", anchor: .top)
                    }
                }
            }
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .background(Palette.bg)
            .accessibilityHidden(panel != .hidden)

            if let ask, panel != .hidden {
                askResults(ask: ask, panel: panel, found: found)
                    .transition(.opacity)
            }
        }
        .motion(Motion.standard, value: panel)
        .navigationTitle(bar ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if panel != .hidden {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        resultsDismissed = true
                        isAsking = false
                    } label: {
                        Glyph(.close, size: Metrics.Spacing.l)
                    }
                    .accessibilityLabel("Close suggestions")
                }
            }
        }
        .onChange(of: askWords) { resultsDismissed = false }
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            if let ask {
                SettingsAskComposer(ask: ask, words: $askWords, isFocused: $isAsking) { words, input in
                    send(words, input: input, ask: ask)
                }
            }
        }
        .onChange(of: isAsking) { _, active in
            if active { resultsDismissed = false }
        }
    }

    private func askResults(ask: SettingsAsk, panel: SettingsAskPanel, found: [SettingsFind]) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                switch panel {
                case .hidden:
                    EmptyView()
                case .suggestions:
                    if let lead = ask.lead {
                        Text(lead).font(.titleLight).foregroundStyle(Palette.fg)
                    }
                    ForEach(ask.examples, id: \.self) { example in
                        Button {
                            askWords = example
                            isAsking = true
                        } label: {
                            Text(example).font(.settingsFigure).foregroundStyle(Palette.fg)
                                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
                                .contentShape(.rect)
                        }
                        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
                        .accessibilityHint("Puts these words in the field")
                    }
                    if ask.findsSettings {
                        SettingsRowButton(
                            title: "All settings", detail: "A to Z", id: AID.settingsAll,
                            zooming: { source in
                                dismissAsk()
                                door?.openSettings(.all, zoom: .from(source))
                            }
                        )
                    }
                case .matches:
                    VStack(spacing: Metrics.Spacing.zero) {
                        ForEach(found) { item in
                            SettingsRowButton(
                                title: item.title, detail: item.detail, id: item.accessibilityID,
                                zooming: { source in
                                    dismissAsk()
                                    door?.openSettings(item, in: settings?.value, zoom: .from(source))
                                }
                            )
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.l)
            .readingWidth()
        }
        .defaultScrollAnchor(panel == .matches ? .top : .bottom)
        .id(panel == .matches)
        .scrollDismissesKeyboard(.immediately)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .background(Palette.bg)
    }

    private func send(_ words: String, input: MainSessionRequest.Input, ask: SettingsAsk) {
        let screen = MainSessionScreen(open: ask.screen, tab: "settings")
        guard thread?.ask(words, screen: screen, input: input) != nil else { return }
        dismissAsk()
        thread?.scroll.go(.bottom)
        door?.closeAll(in: .life)
    }

    private func dismissAsk() {
        askWords = ""
        isAsking = false
    }
}
