import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// What opens as a project's page (`OutsideThread.project`).
struct ProjectPresentation: Identifiable {
    let id = UUID()
    let projectID: String
    let name: String
}

/// A project he found in Search: its name, what it is for, where it stands and its matters, each opening its own page.
struct ProjectPage: View {
    let presentation: ProjectPresentation
    /// Whether he hid this matter, since the project was read too.
    let isHidden: (String) -> Bool
    let refresh: () async -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<ProjectInFull>.self) private var projects

    private var read: ReadState<ProjectInFull> { projects[presentation.projectID] }
    private var isLoading: Bool { read.isAwaitingFirstValue && !reachability.isOutOfReach }

    var body: some View {
        PageShell(isLoading: isLoading) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                heading
                if let project = read.value {
                    SituationView(parts: project.project.situation ?? []).arrivesAfterLoading(1)
                    let shown = project.matters.filter { !isHidden($0.id) }
                    if !shown.isEmpty { matters(shown).arrivesAfterLoading(2) }
                } else if case .failed(let message) = read.phase {
                    PageLoadNotice.failed(message, retry: reload)
                } else if !isLoading {
                    PageLoadNotice.unreachable(retry: reload)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .task { await refresh() }
        .onChange(of: reachability.isOutOfReach) { _, isOutOfReach in
            if !isOutOfReach, read.value == nil { reload() }
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(read.value?.project.name ?? presentation.name).font(.settingsTitle).foregroundStyle(Palette.fg)
                .accessibilityAddTraits(.isHeader)
            if let ended = read.value?.project.status.ended {
                Text(ended).font(.body15).foregroundStyle(Palette.muted)
            }
            if let goal = read.value?.project.goal {
                Text(goal).font(.body15).foregroundStyle(Palette.muted)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
    }

    private func matters(_ rows: [MatterRow]) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text("Matters").font(.heading).foregroundStyle(Palette.muted).accessibilityAddTraits(.isHeader)
            ForEach(rows) { MatterLinkRow(matter: $0) }
        }
    }

    private func reload() { Task { await refresh() } }
}

extension ProjectStatus {
    /// Said only when it is no longer worked on.
    fileprivate var ended: String? {
        switch self {
        case .parked: "Parked"
        case .done: "Done"
        case .dropped: "Dropped"
        case .active, .waiting, .unknown: nil
        }
    }
}
