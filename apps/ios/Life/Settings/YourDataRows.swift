import LifeWire
import LifeUI
import SwiftUI

/// Your data: every source Life reads or once read, what it holds and since when, and whether it reads now.
struct YourDataRows: View {
    @Environment(LifeStore.self) private var life

    var body: some View {
        let sources = Self.sourcesOf(life.integrations.value)
        Group {
            if !sources.isEmpty {
                Part(title: "What Life holds") {
                    RowGroup {
                        ForEach(sources) { source in
                            Row(title: source.name, detail: source.holds ?? source.backfill) {
                                Text(Self.stateWord(source.state)).font(.line).foregroundStyle(Palette.muted)
                            }
                            .accessibilityIdentifier("data.source.\(source.id)")
                        }
                    }
                }
            }
        }
        .task { await life.refreshIntegrations() }
    }

    /// Every source, the pendant and each messaging network; the AI is a provider, not data.
    static func sourcesOf(_ list: IntegrationList?) -> [Integration] {
        (list?.all ?? []).filter { [.voice, .sources, .messaging].contains($0.group) }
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
