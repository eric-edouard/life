import LifeConnector
import SwiftUI

/// What opens inside the full-screen Matter view (`OutsideThread.matter`).
struct MatterPresentation: Identifiable {
    let id = UUID()
    let matterId: String
    let title: String?
    let origin: String?
    let client: String?
    let pairing: Int
}

/// Full-screen Matter view in the same editorial grammar as `AskFullScreenView` (`PageShell`):
/// shows the ending, who moves next ("I'm handling it" / "Hand back") and how it closed, active draft & open asks,
/// what it waits for, its worker, durable conversation, steps, and cited evidence.
struct MatterFullScreenView: View {
    let presentation: MatterPresentation
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()
    @Environment(\.openURL) private var openURL
    @State private var read = ReadState<Matter>()

    private var topMeta: String {
        guard let matter = read.value else { return "Matter" }
        let status: String =
            switch (matter.lifecycle, matter.row.status) {
            case (.closed, _): matter.closed?.ending == .dropped ? "Dropped" : "Done"
            case (.closing, _): "Looks done"
            case (_, .moving): "Moving"
            case (_, .waitingOnSomeone): "Waiting"
            case (_, .stuck): "Stuck"
            case (_, .dormant): "Quiet"
            default: "Matter"
            }
        let deadline = matter.deadline.map { "Due \($0.relativeDay(now: life.now()))" }
        let project = matter.row.project?.name
        return [status, project, deadline].compactMap(\.self).joined(separator: " · ")
    }

    var body: some View {
        PageShell(
            trailingLabel: topMeta
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                if let matter = read.value {
                    matterBody(matter)
                } else if read.phase == .unreachable {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                        NoticeBlock(
                            title: "Can’t reach your Mac",
                            message: "It’ll open as soon as Life is back."
                        )
                        Button("Try again") { Task { await reread() } }
                            .buttonStyle(.pill(.quiet))
                    }
                } else if case .failed = read.phase {
                    NoticeBlock(title: "Life didn't open it.")
                } else {
                    if let title = presentation.title, !title.isEmpty {
                        Text(title)
                            .font(.profileName)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spinner()
                        .frame(maxWidth: .infinity)
                        .padding(.top, Metrics.Spacing.xl)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .task(id: presentation.matterId) {
            await reread()
        }
        .onChange(of: life.asks.items.value?.version) {
            Task { await reread() }
        }
        .onChange(of: life.isOutOfReach) { _, isOutOfReach in
            if !isOutOfReach, read.value == nil { Task { await reread() } }
        }
        .onChange(of: read.value != nil, initial: true) { _, isResolved in
            life.setMatterResolved(presentation.id, isResolved)
        }
        .onDisappear {
            life.setMatterResolved(presentation.id, false)
        }
    }

    /// Who moves next on it, and his "I'm handling it" or hand-back.
    private func controlBar(_ matter: Matter) -> some View {
        let id = matter.row.id
        let state = life.state(of: .matter(id))
        let failure: String? = if case .failed(let err, _) = state { err.reason } else { nil }
        return MatterControlBar(
            matterId: id, mover: matter.whoMovesNext, detail: detail(of: matter),
            isOpen: matter.isOpen, isBusy: state.isRunning, isDisabled: life.isOutOfReach, failureReason: failure
        ) {
            let (startPairing, target) = (life.asks.pairing, life.pairedLife)
            Task {
                await life.holdMatter(id, isHis: matter.control != .owner, for: target)
                guard startPairing == life.asks.pairing else { return }
                await reread()
            }
        }
    }

    // MARK: Matter Body

    @ViewBuilder private func matterBody(_ matter: Matter) -> some View {
        let draftDecision = matter.decisions.first { $0.draft != nil }
        let remainingDecisions = matter.decisions.filter { $0.ref != draftDecision?.ref }

        // 1. Title + Who Moves Next control
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(matter.row.name)
                .font(.profileName)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)

            controlBar(matter)

            if let closed = matter.closed { MatterProof(closed: closed) }

            // His word on the whole matter: an ask's Mark as done ends its step alone (4 Dec 2026).
            if matter.isOpen {
                HStack(spacing: Metrics.Spacing.s) {
                    closeChip(matter, title: "Mark matter done", isDropped: false)
                    closeChip(matter, title: "Drop matter", isDropped: true)
                }
            }
        }

        // 2. The Ending (goal)
        if let goal = matter.row.goal?.text.trimmingCharacters(in: .whitespacesAndNewlines), !goal.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                MatterSectionHeading("Ending")
                Text(goal)
                    .font(.threadBody)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }

        // 3. Current Draft (if one is waiting)
        if let draftDecision, let draft = DraftBlock(check: draftDecision, isBoxed: false) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                HStack {
                    MatterSectionHeading("Current draft")
                    Spacer(minLength: 0)
                    QuietChip("Review & edit") {
                        door?.open(.ask(.ref(draftDecision.ref)), zoomFrom: zoomID(zoomScope)) {
                            Task { await reread() }
                        }
                    }
                }
                draft
            }
            .pageZoomSource(zoomID(zoomScope))
        }

        // 4. Other open asks on this matter
        if !remainingDecisions.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                MatterSectionHeading("Waiting on you")
                AskList(rows: AskRow.rows(of: remainingDecisions.map(\.ref), ask: life.asks.ask), isOnTheirMatter: true)
            }
        }

        // 5. What it waits for
        if let watch = matter.watch {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                MatterSectionHeading("Waiting for")
                MatterWaitStrip(
                    expects: watch.expects,
                    detail: [
                        watch.who.map { "From \($0)" }, watch.until.map { "Life looks again \(formatted($0))" },
                    ].compactMap(\.self).joined(separator: " · ")
                )
            }
        }

        // 6. Its worker
        if let agent = matter.worker {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                MatterSectionHeading(agent.runtimeName == .pi ? "Coding progress" : "Agent progress")
                MatterCodingStrip(
                    agent: agent,
                    work: matter.work,
                    isOwnerHolding: matter.control == .owner,
                    openLink: { openURL($0) }
                )
            }
        }

        // 7. Situation / Overview (Life's Markdown reading)
        if !matter.situation.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                MatterSectionHeading("Overview")
                SituationView(parts: matter.situation)
            }
        }

        // 8. Durable Conversation (his words told on this matter)
        if !matter.told.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                MatterSectionHeading("Conversation")
                MatterConversationList(entries: matter.told, formatTime: formatted)
            }
        }

        // 9. Steps
        if !matter.steps.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                MatterSectionHeading("Steps")
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    ForEach(matter.steps) { step in
                        MatterStepRow(step: step)
                    }
                }
            }
        }

        // 10. Cited Evidence
        if !matter.sources.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                MatterSectionHeading("Evidence")
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    ForEach(matter.sources.indices, id: \.self) { i in
                        MatterEvidenceRow(source: matter.sources[i], formatTime: formatted)
                    }
                }
            }
        }

        // 11. Open premises (unknowns)
        if !matter.unknowns.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                MatterSectionHeading("Open questions")
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    ForEach(matter.unknowns, id: \.self) { unknown in
                        Text("• \(unknown)")
                            .font(.body15)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    // MARK: Helpers

    private func closeChip(_ matter: Matter, title: String, isDropped: Bool) -> some View {
        let id = matter.row.id
        let what = isDropped ? "Drop" : "Close"
        return QuietChip(title, isBusy: life.state(of: .matter(id)).isRunning) {
            let target = life.pairedLife
            door?.open(
                .confirm(
                    .init(
                        title: "\(what) \"\(matter.row.name)\"?",
                        message: isDropped
                            ? "Every open step ends as won't be done, and its to-do items leave your list."
                            : "Every open step ends as done, and its to-do items are ticked.",
                        action: isDropped ? "Drop it" : "Mark done"
                    ) {
                        let startPairing = life.asks.pairing
                        Task {
                            await life.closeMatter(id, isDropped: isDropped, for: target)
                            guard startPairing == life.asks.pairing else { return }
                            await reread()
                        }
                    }))
        }
        .disabled(life.isOutOfReach)
    }

    private func detail(of matter: Matter) -> String? {
        if let closed = matter.closed {
            let ended = closed.ending == .dropped ? "Dropped" : "Done"
            return "\(ended)\(closed.proof == .owner ? " on your word" : "") · \(formatted(closed.at))"
        }
        return matter.isOpen && matter.control == .life ? matter.mode.line : nil
    }

    private func formatted(_ date: Date) -> String { date.relativeDay(now: life.now(), withTime: true) }

    private func reread() async {
        guard life.asks.pairing == presentation.pairing else { return }
        if let origin = presentation.origin, !DecisionNotification.isOf(life: origin, pairedWith: life.pairedOrigin) {
            return
        }
        if let client = presentation.client,
            !DecisionNotification.isOf(
                life: presentation.origin, client: client, pairedWith: life.pairedOrigin, clientID: life.pairedClientID)
        {
            return
        }
        await life.readMatter(
            presentation.matterId, at: presentation.origin.flatMap(URL.init(string:)), clientID: presentation.client
        ) {
            read.apply($0)
        }
    }
}
