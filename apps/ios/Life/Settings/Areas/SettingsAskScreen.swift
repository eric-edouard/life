import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Any change, in his words: they go to Life as an ordinary ask, with the page he was on, and the answer shows in the
/// chat. Typing also finds settings by any of their names.
struct SettingsAskScreen: View {
    let ask: SettingsAsk
    let close: () -> Void
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(LifeThread.self) private var thread
    @Environment(OutsideThreadDoor.self) private var door
    @State private var words = ""
    @FocusState private var isWriting: Bool

    var body: some View {
        let typed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        let found =
            ask.findsSettings && !typed.isEmpty
            ? SettingsFind.matches(typed, in: settings.value, pendantState: onboarding?.pendantState) : []
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                if typed.isEmpty {
                    if let lead = ask.lead {
                        Text(lead).font(.titleLight).foregroundStyle(Palette.fg)
                    }
                    ForEach(ask.examples, id: \.self) { example in
                        Button {
                            words = example
                            isWriting = true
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
                        SettingsRowButton(title: "All settings", detail: "A to Z", id: AID.settingsAll) {
                            open(.all)
                        }
                    }
                } else {
                    VStack(spacing: Metrics.Spacing.zero) {
                        ForEach(found) { item in
                            SettingsRowButton(
                                title: item.title, detail: item.detail, id: item.accessibilityID,
                                zooming: {
                                    close()
                                    door.openSettings(item, in: settings.value, zoom: .from($0))
                                })
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.l)
            .readingWidth()
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .background(Palette.bg)
        .sheetBars { SheetHeader(close: close) }
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { field }
        .presentationBackground(Palette.bg)
    }

    private var field: some View {
        DictationField(
            prompt: ask.prompt, text: $words, axis: .vertical, focused: $isWriting, send: send
        )
        .font(.titleLight).foregroundStyle(Palette.fg)
        .padding(.leading, Metrics.gutter).padding(.trailing, Metrics.Spacing.compact)
        .padding(.vertical, Metrics.Spacing.compact)
        .frame(minHeight: Metrics.Settings.askPill)
        .glassEffect(.control, in: .rect(cornerRadius: Metrics.Settings.askPill / 2))
        .readingWidth()
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
    }

    private func open(_ path: SettingsPath) {
        close()
        door.openSettings(path, zoom: .system)
    }

    private func send() {
        let screen = MainSessionScreen(open: ask.screen, tab: "settings")
        guard thread.ask(words, screen: screen) != nil else { return }
        words = ""
        thread.scroll.go(.bottom)
        door.closeAll(in: .life)
    }
}
