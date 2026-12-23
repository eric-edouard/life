import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// Your data: every source Life reads or once read, what it holds and since when, and whether it reads now. Each
/// can be hidden from memory and shown again (`memory.hiddenSources`), his tap alone after "Are you sure?".
struct YourDataRows: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?

    var body: some View {
        let sources = Self.sourcesOf(integrations.value)
        let setting = settings.value?.setting(HiddenSources.key)
        let hidden = HiddenSources.of(setting?.value)
        // A VStack, never a Group: an empty Group has no view to hang `.task` on, so a cold open would load nothing.
        VStack(spacing: Metrics.Spacing.zero) {
            if !sources.isEmpty {
                Part(title: "What Life holds") {
                    RowGroup {
                        ForEach(sources) { source in
                            let name = source.source
                            let isHidden = name.map(hidden.contains) ?? false
                            Row(title: source.name, detail: source.holds ?? source.backfill) {
                                if let name, let setting {
                                    Menu {
                                        Button(isHidden ? "Show in memory" : "Hide from memory") {
                                            confirm(source.name, name, isHidden: isHidden, setting, hidden)
                                        }
                                    } label: {
                                        RowValue(text: Self.word(source.state, isHidden: isHidden))
                                    }
                                    .accessibilityLabel(source.name)
                                } else {
                                    Text(Self.word(source.state, isHidden: isHidden))
                                        .font(.line).foregroundStyle(Palette.muted)
                                }
                            }
                            .accessibilityIdentifier("data.source.\(source.id)")
                        }
                    }
                }
                .disabled(life.isOutOfReach)
                if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            }
        }
        .task {
            await life.refreshIntegrations()
            if settings.value == nil { await life.refreshSettings() }
        }
    }

    private func confirm(_ title: String, _ name: String, isHidden: Bool, _ setting: Setting, _ hidden: [String]) {
        let next = HiddenSources.after(hidden, name, isHidden: isHidden)
        door?.open(
            .confirm(
                .init(
                    title: isHidden ? "Show \(title) in memory?" : "Hide \(title) from memory?",
                    message: isHidden
                        ? "Everything Life read from \(title) comes back into your days, search, people and matters."
                        : "Your days, search, people and matters leave it out. Life keeps reading it so Show in memory is instant; summaries about people and projects may still mention it.",
                    action: isHidden ? "Show in memory" : "Hide from memory", isDestructive: !isHidden
                ) {
                    failure = nil
                    Task {
                        failure = await life.changeSetting(
                            setting, to: next, confirmed: true)
                    }
                }))
    }

    /// Every source Life reads or once read, the pendant and each messaging network; the AI is a provider, not data.
    /// One off that holds nothing was never connected.
    static func sourcesOf(_ list: IntegrationList?) -> [Integration] {
        (list?.all ?? []).filter {
            [.voice, .sources, .messaging].contains($0.group)
                && ($0.state != .off || $0.holds != nil || $0.backfill != nil)
        }
    }

    /// Its row's word: "Hidden" while hidden from memory, else whether Life reads it now.
    static func word(_ state: Integration.State, isHidden: Bool) -> String {
        isHidden ? "Hidden" : stateWord(state)
    }

    /// Whether Life reads it now, in a word.
    static func stateWord(_ state: Integration.State) -> String {
        switch state {
        case .working: "Reading"
        case .connecting: "Connecting"
        case .broken: "Needs a fix"
        case .waitingOnUser: "Needs you"
        case .off, .unknown: "Off"
        }
    }
}
