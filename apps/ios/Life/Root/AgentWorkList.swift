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
    @Environment(\.dynamicTypeSize) private var textSize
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
                // In the largest text Try again stands under the words, as Change does.
                let row =
                    textSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.xs))
                    : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
                row {
                    notice(failure).frame(maxWidth: .infinity, alignment: .leading)
                    Button(PhoneCopy.tryAgain, action: retry).buttonStyle(.pill(.quiet))
                }
            } else if !lines.isEmpty {
                AtMost(height: room) {
                    ViewThatFits(in: .vertical) {
                        rows
                        scrollingRows
                    }
                }
            }
        }
        .animation(Motion.toast, value: lines.map(\.id))
        .onChange(of: agentWork[""].phase, initial: true) { _, phase in
            switch phase {
            case .failed(let why):
                failure = why
                if work == nil { life.reportUiFailure("activity", action: "shown") }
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

    /// More than fits: what leaves softens out at both edges, and at rest neither end is under a fade.
    private var scrollingRows: some View {
        ScrollView { rows }
            .contentMargins(.top, Metrics.Spacing.s, for: .scrollContent)
            .contentMargins(.bottom, Metrics.Spacing.xl, for: .scrollContent)
            .mask {
                VStack(spacing: Metrics.Spacing.zero) {
                    LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                        .frame(height: Metrics.Spacing.s)
                    Rectangle()
                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                        .frame(height: Metrics.Spacing.xl)
                }
            }
    }

    private func notice(_ words: String) -> some View {
        Text(words)
            .font(.line)
            .foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, Metrics.Spacing.s)
            .padding(.leading, Spinner.Size.workPage.rawValue + Metrics.Spacing.m)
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
    @Environment(\.dynamicTypeSize) private var textSize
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
                Text([work.meta(at: now), work.runsOn?.words].compactMap { $0 }.joined(separator: " · "))
                    .contentTransition(.numericText())
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(textSize.isAccessibilitySize ? nil : 1)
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
