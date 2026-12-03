import LifeConnector
import SwiftUI

/// What opens inside the full-screen Matter view (`OutsideThread.matter`).
struct MatterPresentation: Identifiable {
    let id = UUID()
    let matterId: String
    let title: String?
    let sourceID: String?
}

/// Full-screen Matter view wrapped in `ZoomPageShell`: shows the matter's title, its open asks as text-first link rows,
/// and Life's situation reading (or goal until the night writes one).
struct MatterFullScreenView: View {
    let presentation: MatterPresentation
    @Environment(LifeStore.self) private var life
    @Environment(\.zoomNamespace) private var zoomNamespace
    @State private var read = ReadState<Matter>()

    var body: some View {
        ZoomPageShell(sourceID: presentation.sourceID, namespace: zoomNamespace, trailingLabel: "Matter") {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let matter = read.value {
                    Text(matter.row.name)
                        .font(.profileName)
                        .foregroundStyle(Palette.fg)
                    if !matter.checks.isEmpty {
                        ItemsBlock(refs: matter.checks.map(\.ref), isOnTheirMatter: true)
                    }
                    if matter.situation.isEmpty, let goal = matter.row.goal?.text {
                        Text(goal)
                            .font(.threadBody)
                            .foregroundStyle(Palette.fg)
                    } else {
                        SituationView(parts: matter.situation)
                    }
                } else if case .failed = read.phase {
                    NoticeBlock(title: "Life didn't open it.")
                } else {
                    if let title = presentation.title, !title.isEmpty {
                        Text(title)
                            .font(.profileName)
                            .foregroundStyle(Palette.fg)
                    }
                    Spinner()
                        .frame(maxWidth: .infinity)
                        .padding(.top, Metrics.Spacing.xl)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .task(id: presentation.matterId) {
            await life.readMatter(presentation.matterId) { read.apply($0) }
        }
    }
}
