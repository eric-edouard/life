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
    @Environment(LifeStore.self) private var life
    @State private var read = ReadState<ProjectInFull>()

    private var isLoading: Bool { read.isAwaitingFirstValue && !life.isOutOfReach }

    var body: some View {
        PageShell(isLoading: isLoading) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                heading
                if let project = read.value {
                    SituationView(parts: project.project.situation ?? []).arrivesAfterLoading(1)
                    // One he hid since this was read goes at once, whether or not Life answers again.
                    let shown = project.matters.filter {
                        life.showsHiddenInLife || !life.hiddenInLife.hides(matterID: $0.id)
                    }
                    if !shown.isEmpty { matters(shown).arrivesAfterLoading(2) }
                } else if case .failed(let message) = read.phase {
                    PageLoadNotice.failed(message, retry: reload)
                } else if !isLoading {
                    PageLoadNotice.unreachable(retry: reload)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .task { await load() }
        .onChange(of: life.isOutOfReach) { _, isOutOfReach in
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

    private func reload() { Task { await load() } }

    private func load() async {
        let asked = Date.now
        read.apply(.started)
        do {
            read.apply(.succeeded(try await life.api.readProject(presentation.projectID), asked))
        } catch {
            read.apply(.failed(MCPError.of(error)))
        }
    }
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
