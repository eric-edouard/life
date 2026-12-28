import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// A Settings page: its title and question at the top of one scroll, with the real shared `AskComposer` floating under
/// it in place. Uses an inline bar title only when `bar` is specified; otherwise only the scrolling title.
struct SettingsPageScaffold<Content: View>: View {
    let title: String
    var titleFont = TypeStep.settingsTitle
    var question: String?
    /// The bar's own inline title, shown only when specified (e.g. the first screen's "Settings").
    var bar: String?
    /// What the composer asks about; nil draws none.
    var ask: SettingsAsk?
    /// Whether this page can expand to two columns on wide Mac panes (no-op on iPhone and Duo).
    var isWide = false
    @ViewBuilder let content: Content

    @State private var askWords = ""
    @State private var resultsDismissed = false
    @FocusState private var isAsking: Bool
    /// Another field on this page has the software keyboard: the composer gives it the room.
    @State private var isTypingElsewhere = false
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
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        // The first screen has none while a card stands in its place.
                        if !title.isEmpty {
                            Text(title).font(titleFont).foregroundStyle(Palette.fg)
                                .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                        }
                        if let question {
                            Text(question).font(.titleLight).foregroundStyle(Palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.bottom, Metrics.Spacing.l)
                    content
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Metrics.gutter)
                .padding(.bottom, Metrics.Spacing.xl)
                .settingsPageColumn(wide: isWide)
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
        .settingsPageFoot(
            ask: ask, words: $askWords, isFocused: $isAsking, isTypingElsewhere: isTypingElsewhere
        ) { words, input in
            guard let ask else { return }
            send(words, input: input, ask: ask)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { notice in
            let end = notice.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
            let hasKeys = end.map { KeyboardNotice.hasKeys(end: $0, screen: (notice.object as? UIScreen)?.bounds) }
            setTypingElsewhere(hasKeys == true && !isAsking && door?.isSettingsUncovered != false)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            setTypingElsewhere(false)
        }
        .onChange(of: isAsking) { _, active in
            if active {
                resultsDismissed = false
                setTypingElsewhere(false)
            }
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
        guard SettingsAskSend.send(words, input: input, ask: ask, thread: thread, door: door) else { return }
        dismissAsk()
    }

    private func dismissAsk() {
        askWords = ""
        isAsking = false
    }

    private func setTypingElsewhere(_ isTyping: Bool) {
        guard isTyping != isTypingElsewhere else { return }
        Motion.animate(Motion.keyboard) { isTypingElsewhere = isTyping }
    }
}

/// Shared send path used by both the phone's `SettingsAskComposer` and the Mac Settings column's "Ask Life" row.
enum SettingsAskSend {
    @MainActor @discardableResult
    static func send(
        _ words: String,
        input: MainSessionRequest.Input,
        ask: SettingsAsk,
        thread: LifeThread?,
        door: OutsideThreadDoor?
    ) -> Bool {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let screen = MainSessionScreen(open: ask.screen, tab: "settings")
        guard thread?.ask(trimmed, screen: screen, input: input) != nil else { return false }
        thread?.scroll.go(.bottom)
        door?.closeAll(in: .life)
        return true
    }
}
