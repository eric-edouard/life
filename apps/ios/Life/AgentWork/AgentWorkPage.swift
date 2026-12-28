import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// "Working on" (glossary, "agent work overview"): each worker's turn under way, then "Just finished" for ten minutes.
/// One list keyed by turn, so a turn that ends glides from its place to the top of "Just finished", its ring closing
/// in `ok`; a new one rises in; nothing jumps. Each row: its ring (its provider's mark inside), what it's about (opening
/// its matter, in `ai` with `↗`), its step in its own words, where it stands, and what runs it (mark, provider, model),
/// all in T3's and the agent's words. Read on the same poll as the pill.
struct AgentWorkPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<AgentWorkNow>.self) private var agentWork
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    /// Why its first read failed: stays through the poll's next tries, until one succeeds.
    @State private var failure: String?

    private var isWaiting: Bool { agentWork.value == nil }

    private enum Line: Identifiable, Equatable {
        case work(AgentWork)
        case finishedHeading
        case empty

        var id: String {
            switch self {
            case .work(let work): "turn.\(work.turn)"
            case .finishedHeading: "finished"
            case .empty: "empty"
            }
        }
    }

    private var lines: [Line] {
        guard let now = agentWork.value else { return [] }
        if now.running.isEmpty && now.finished.isEmpty { return [.empty] }
        return now.running.map(Line.work) + (now.finished.isEmpty ? [] : [.finishedHeading])
            + now.finished.map(Line.work)
    }

    var body: some View {
        PageShell(isLoading: isWaiting && failure == nil && !life.isOutOfReach) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text("Working on")
                    .font(.largeTitle)
                    .foregroundStyle(Palette.fg)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier(AID.agentWorkPage)
                    .padding(.bottom, Metrics.Spacing.m)
                if !isWaiting {
                    TimelineView(.periodic(from: .now, by: 30)) { context in
                        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                            ForEach(lines) { line in
                                row(line, at: context.date)
                                    .appears()
                            }
                        }
                    }
                    .arrivesAfterLoading(1)
                } else if life.isOutOfReach {
                    PageLoadNotice.unreachable { refresh() }
                } else if let failure {
                    PageLoadNotice.failed(failure) { refresh() }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .animation(Motion.toast, value: lines.map(\.id))
        }
        .task { await life.refreshAgentWork() }
        .onChange(of: agentWork[""].phase, initial: true) { _, phase in
            switch phase {
            case .failed(let why):
                failure = why
                life.reportUiFailure("activity", action: "shown")
            case .unreachable, .notPaired:
                failure =
                    life.isUnknownPhone
                    ? "Your computer doesn’t know this \(DestinationCopy.phone) right now."
                    : GlanceCopy.canTReachYourComputer
                life.reportUiFailure("activity", action: "shown")
            case .loaded:
                failure = nil
                life.clearUiFailure("activity")
            case .idle, .loading: break
            }
        }
    }

    /// His "Try again": back under the spinner, unlike the poll's own tries.
    private func refresh() {
        if failure != nil { life.reportUiFailure("activity", action: "retry") }
        failure = nil
        Task { await life.refreshAgentWork() }
    }

    @ViewBuilder private func row(_ line: Line, at now: Date) -> some View {
        switch line {
        case .empty:
            Text("Nothing running.")
                .font(.body15)
                .foregroundStyle(Palette.muted)
                .padding(.vertical, Metrics.Spacing.m)
        case .finishedHeading:
            MatterSectionHeading("Just finished")
                .padding(.top, Metrics.Spacing.xl)
                .padding(.bottom, Metrics.Spacing.xs)
        case .work(let work):
            WorkRow(work: work, now: now, zoomScope: zoomScope)
        }
    }
}

/// One turn on "Working on": its ring, then its words.
private struct WorkRow: View {
    let work: AgentWork
    let now: Date
    let zoomScope: UUID
    @Environment(LifeReachability.self) private var reachability
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    var body: some View {
        Button(action: openMatter) {
            HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                WorkRing(work: work, diameter: .workPage)
                    .padding(.top, Metrics.Spacing.optical)
                VStack(alignment: .leading, spacing: Metrics.Spacing.tight) {
                    title
                    if work.endedAt == nil, let doing = work.doing, doing != work.title {
                        Text(doing)
                            .font(.line)
                            .foregroundStyle(Palette.fg.opacity(0.85))
                            .lineLimit(2)
                            .contentTransition(.interpolate)
                    }
                    HStack(spacing: Metrics.Spacing.xs) {
                        Text(work.meta(at: now)).contentTransition(.numericText())
                        if let runsOn = work.runsOn {
                            Text("·")
                            ProviderMark(driver: runsOn.driver, size: 10, isQuiet: true)
                            Text(runsOn.words)
                        }
                    }
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
                    .padding(.top, Metrics.Spacing.optical)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, Metrics.Spacing.m)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        // Not `.disabled`: a row with no matter reads at full strength, it only opens nothing.
        .allowsHitTesting(work.matter != nil)
        .pageZoomSource(zoomID(zoomScope, "turn.\(work.turn)"))
        .animation(Motion.toast, value: work)
        .accessibilityElement(children: .combine)
    }

    /// What it's about: a link to its matter in `ai`, the `↗` glued to its last word; plain when it has none.
    private var title: some View {
        Text(work.matter == nil ? work.title : "\(work.title)\u{00A0}↗")
            .font(.rowTitle)
            .foregroundStyle(work.matter == nil ? Palette.fg : Palette.ai)
            .lineLimit(2)
    }

    private func openMatter() {
        guard let matter = work.matter else { return }
        door?.open(
            .matter(
                MatterPresentation(
                    matterId: matter, title: work.title, origin: reachability.pairedOrigin?.absoluteString,
                    client: reachability.pairedClientID, pairing: cards.pairing)),
            zoom: .from(zoomID(zoomScope, "turn.\(work.turn)")))
    }
}
