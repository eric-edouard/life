import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// The agents in the open session pill (glossary, "agent work overview"): each worker's turn under way, then "Just
/// finished" for ten minutes. One list keyed by turn, so a turn that ends glides to the top of "Just finished", its ring
/// closing in `ok`; nothing jumps. Past `room` it scrolls. Nothing to say: it takes no place at all.
struct AgentWorkList: View {
    /// None while his computer is out of reach, or before its first read.
    let work: AgentWorkNow?
    let isOutOfReach: Bool
    let room: CGFloat
    let now: Date
    let open: (MatterPresentation) -> Void

    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<AgentWorkNow>.self) private var agentWork
    /// Why its first read failed: stays through the poll's next tries, until one succeeds.
    @State private var failure: String?

    private enum Line: Identifiable, Equatable {
        case work(AgentWork)
        case finishedHeading

        var id: String {
            switch self {
            case .work(let work): "turn.\(work.turn)"
            case .finishedHeading: "finished"
            }
        }
    }

    private var lines: [Line] {
        guard let work else { return [] }
        return work.running.map(Line.work) + (work.finished.isEmpty ? [] : [.finishedHeading])
            + work.finished.map(Line.work)
    }

    var body: some View {
        Group {
            if isOutOfReach {
                notice(GlanceCopy.canTReachYourComputer)
            } else if work == nil, let failure {
                HStack(spacing: Metrics.Spacing.s) {
                    notice(failure)
                    Spacer(minLength: 0)
                    Button(PhoneCopy.tryAgain, action: retry).buttonStyle(.pill(.quiet))
                }
            } else if !lines.isEmpty {
                AtMost(height: room) {
                    ViewThatFits(in: .vertical) {
                        rows
                        ScrollView { rows }
                    }
                }
            }
        }
        .animation(Motion.toast, value: lines.map(\.id))
        .onChange(of: agentWork[""].phase, initial: true) { _, phase in
            switch phase {
            case .failed(let why):
                failure = why
                life.reportUiFailure("activity", action: "shown")
            case .unreachable, .notPaired: break
            case .loaded:
                failure = nil
                life.clearUiFailure("activity")
            case .idle, .loading: break
            }
        }
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            ForEach(lines) { line in
                switch line {
                case .finishedHeading:
                    Text("Just finished")
                        .font(.metaStrong)
                        .foregroundStyle(Palette.muted)
                        .padding(.top, Metrics.Spacing.s)
                        .accessibilityAddTraits(.isHeader)
                        .appears()
                case .work(let work):
                    AgentWorkRow(work: work, now: now, open: open).appears()
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func notice(_ words: String) -> some View {
        Text(words)
            .font(.line)
            .foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, Metrics.Spacing.s)
    }

    private func retry() {
        life.reportUiFailure("activity", action: "retry")
        failure = nil
        Task { await life.refreshAgentWork() }
    }
}

/// One agent's turn: its ring (its provider's mark inside), what it's about (opening its matter, in `ai` with `↗`), its
/// step in its own words, where it stands and what runs it. With no matter there is nothing more to open: no button.
private struct AgentWorkRow: View {
    let work: AgentWork
    let now: Date
    let open: (MatterPresentation) -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(ThreadRequests.self) private var cards

    var body: some View {
        Group {
            if let matter = work.matter {
                Button {
                    Haptics.play(.selection)
                    open(
                        MatterPresentation(
                            matterId: matter, title: work.title, origin: reachability.pairedOrigin?.absoluteString,
                            client: reachability.pairedClientID, pairing: cards.pairing))
                } label: {
                    words.contentShape(.rect)
                }
                .buttonStyle(.plain)
            } else {
                words
            }
        }
        .animation(Motion.toast, value: work)
        .accessibilityElement(children: .combine)
    }

    private var words: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            WorkRing(work: work, diameter: .workPage)
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(work.matter == nil ? work.title : "\(work.title)\u{00A0}↗")
                    .font(.lineStrong)
                    .foregroundStyle(work.matter == nil ? Palette.fg : Palette.ai)
                if work.endedAt == nil, let doing = work.doing, doing != work.title {
                    Text(doing)
                        .font(.line)
                        .foregroundStyle(Palette.fg.opacity(0.85))
                        .contentTransition(.interpolate)
                }
                HStack(spacing: Metrics.Spacing.xs) {
                    Text(work.meta(at: now)).contentTransition(.numericText())
                    if let runsOn = work.runsOn {
                        Text("·")
                        Text(runsOn.words)
                    }
                }
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .lineLimit(1)
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
        }
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.tapTarget)
    }
}

/// Its content's own height, offered no more than `height`.
private struct AtMost: Layout {
    let height: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: height)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: height))
    }
}
