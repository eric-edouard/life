import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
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

/// Full-screen Matter view in the same editorial grammar as `CardFullScreenView` (`PageShell`):
/// shows the ending, who moves next ("I'm handling it" / "Let Life handle it") and how it closed, active draft & open requests for the owner,
/// what it waits for, its worker, durable conversation, steps, and cited evidence.
struct MatterFullScreenView: View {
    let presentation: MatterPresentation
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ThreadRequests.self) private var cards
    @Environment(ReadStore<Matter>.self) private var matters
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()
    @Environment(\.openURL) private var openURL

    private var read: ReadState<Matter> { matters[presentation.matterId] }

    private var isLoading: Bool { read.isAwaitingFirstValue && !life.isOutOfReach }
    private var isHiddenInLife: Bool {
        settingsRead.value?.hiddenInLife?.matterIDs.contains(presentation.matterId) == true
    }

    private var knownTitle: String? { read.value?.row.name ?? presentation.title.flatMap { $0.isEmpty ? nil : $0 } }

    private var topMeta: String {
        guard let matter = read.value else { return GlanceCopy.matter }
        let deadline = matter.deadline.map { "Due \($0.relativeDay(now: life.now()))" }
        let project = matter.row.project?.name
        return [project, deadline].compactMap(\.self).joined(separator: " · ")
    }

    var body: some View {
        PageShell(
            trailingLabel: topMeta, isLoading: isLoading
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    if knownTitle != nil { heading }
                    if let matter = read.value { matterControls(matter).arrivesAfterLoading(1) }
                }
                if let matter = read.value {
                    matterBody(matter)
                } else if case .failed(let message) = read.phase {
                    PageLoadNotice.failed(message) { refreshMatter() }
                } else if !isLoading {
                    PageLoadNotice.unreachable { refreshMatter() }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .task(id: presentation.matterId) {
            await reread()
        }
        .onChange(of: cards.read.value?.version) {
            refreshMatter()
        }
        .onChange(of: life.isOutOfReach) { _, isOutOfReach in
            if !isOutOfReach, read.value == nil { refreshMatter() }
        }
    }

    /// Who moves next on it, and his "I'm handling it" or hand-back.
    private func controlBar(_ matter: Matter) -> some View {
        let id = matter.row.id
        let state = life.state(of: .matter(id))
        let failure: String? = if case .failed(let err, _) = state { err.reason } else { nil }
        let isNeedsOwner: Bool =
            matter.lifecycle == .closing || matter.row.status == .stuck || !matter.requestsForOwner.isEmpty
        return MatterControlBar(
            matterId: id, mover: matter.whoMovesNext, isNeedsOwner: isNeedsOwner,
            detail: matterDetail(of: matter, formatted: formatted),
            canChangeResponsibility: matter.canChangeResponsibility, isBusy: state.isRunning,
            isDisabled: life.isOutOfReach, failureReason: failure
        ) {
            let (startPairing, target) = (cards.pairing, life.pairedLife)
            Task {
                await life.holdMatter(id, isHis: matter.control != .owner, for: target)
                guard startPairing == cards.pairing else { return }
                await reread()
            }
        }
    }

    // MARK: Matter Body

    /// Its status over its title. The title he tapped stands from the first frame and never moves: the status, which
    /// only the read knows, fades into room already kept for it.
    private var heading: some View {
        let badge = read.value.map(matterStatusBadge(of:))
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(badge?.label ?? GlanceCopy.matter)
                .font(.metaStrong)
                .foregroundStyle(badge?.tint ?? .clear)
                .padding(.horizontal, Metrics.Spacing.m)
                .padding(.vertical, Metrics.Spacing.xs)
                .pillFill(badge?.fill ?? .clear)
                .animation(Motion.follows) { $0.opacity(badge == nil ? 0 : 1) }
                .accessibilityHidden(badge == nil)

            Text(knownTitle ?? "")
                .font(.profileName)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if isHiddenInLife {
                Text("Hidden in Life")
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
            }
        }
        .arrivesAfterLoading(presentation.title == nil ? 1 : nil)
    }

    /// Who moves next, what waits on him, and closing it.
    private func matterControls(_ matter: Matter) -> some View {
        let draftRequest = matter.requestsForOwner.first { $0.draft != nil }
        let remainingRequests = matter.requestsForOwner.filter { $0.ref != draftRequest?.ref }
        let hasPendingWork = !matter.requestsForOwner.isEmpty
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            controlBar(matter)

            if let closed = matter.closed { MatterProof(closed: closed) }

            // Open owner questions directly beneath ownership, before closure actions.
            if !remainingRequests.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    MatterSectionHeading("Waiting on you")
                    CardList(
                        rows: CardRow.rows(of: remainingRequests.map(\.ref), ask: cards.askOnAMatter),
                        isOnTheirMatter: true)
                }
            }

            // Mark step done also closes the matter when it completes the last open step.
            if matter.canChangeResponsibility {
                HStack(spacing: Metrics.Spacing.s) {
                    closeChip(
                        matter, title: "Mark matter done", isDropped: false,
                        isPrimary: matter.lifecycle == .closing && !hasPendingWork,
                        isMuted: hasPendingWork)
                    closeChip(matter, title: "Drop matter", isDropped: true, isPrimary: false, isMuted: true)
                }
            }
        }
    }

    @ViewBuilder private func matterBody(_ matter: Matter) -> some View {
        let draftRequest = matter.requestsForOwner.first { $0.draft != nil && ($0.reviewFiles ?? []).isEmpty }

        // 2. The Goal (native when no visual briefing replaces it)
        if matter.activeVisual == nil,
            let goal = matter.row.goal?.text.trimmingCharacters(in: .whitespacesAndNewlines), !goal.isEmpty
        {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                MatterSectionHeading("The goal")
                Text(goal)
                    .font(.threadBody)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            .arrivesAfterLoading(2)
        }

        // 3. Current Draft (if one is waiting): the same card the chat and card pages draw, at its most minimal.
        if let draftRequest {
            DraftCard(requestForOwner: draftRequest, context: .matter)
                .id(draftRequest.ref)
                .arrivesAfterLoading(2)
        }

        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) { matterRecord(matter) }
            .arrivesAfterLoading(3)
    }

    /// What Life knows of it, under what asks something of him.
    @ViewBuilder private func matterRecord(_ matter: Matter) -> some View {
        // 3b. Generative visual briefing (replaces static Goal + Overview + Open questions while keeping
        // ownership controls, drafts, waiting strip, verbatim proof/pendant audio, conversation, and Details native).
        let featuredSources: [Matter.EvidenceSource] =
            matter.activeVisual == nil
            ? []
            : Array(
                matter.sources
                    .filter { $0.quote?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false }
                    .sorted { $0.at > $1.at }
                    .prefix(2)
            )
        let featuredRefs = Set(featuredSources.map(\.ref))
        let remainingSources =
            matter.activeVisual == nil
            ? matter.sources
            : matter.sources.filter { !featuredRefs.contains($0.ref) }

        if let visual = matter.activeVisual {
            RichVisualView(visual: visual)
            if !featuredSources.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    MatterSectionHeading("Sources")
                    VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                        ForEach(featuredSources.indices, id: \.self) { i in
                            MatterEvidenceRow(source: featuredSources[i], formatTime: formatted)
                        }
                    }
                }
            }
        }

        // 4. What it waits for (always native so authoritative who/when Life looks again stays visible)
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
                MatterSectionHeading(agent.branch == nil ? "Agent progress" : "Coding progress")
                MatterCodingStrip(
                    agent: agent,
                    work: matter.work,
                    isOwnerHolding: matter.control == .owner,
                    openLink: { openURL($0) }
                )
            }
        }

        // 7. Situation / Overview (Life's Markdown reading; replaced by `RichVisualView` when activeVisual is present)
        if matter.activeVisual == nil, !matter.situation.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                MatterSectionHeading("Overview")
                SituationView(parts: matter.situation)
            }
        }

        // 7b. How Life handles it: his rules on it and the broader ones reaching it.
        HowLifeHandles(
            title: "How Life handles this matter", subject: matter.instructionSubject, name: matter.row.name)

        SettingsRowButton(
            title: isHiddenInLife ? "Show in Life" : PhoneCopy.hideInLife,
            detail: isHiddenInLife
                ? "Hidden from lists, search, widgets, and alerts"
                : "Keep out of lists, search, widgets, and alerts"
        ) {
            let target = HiddenInLifeTarget.matter(id: matter.row.id, name: matter.row.name)
            let hidden = isHiddenInLife
            Task { _ = hidden ? await life.showInLife(target) : await life.hideInLife(target) }
        }
        .disabled(life.isOutOfReach)

        // 8. Durable Conversation (his words told on this matter — always native)
        if !matter.told.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                MatterSectionHeading("Conversation")
                MatterConversationList(entries: matter.told, formatTime: formatted)
            }
        }

        // 9–11. Steps, Cited Evidence & Open questions: collapsed under native Details when a visual briefing is active
        // (omitting empty disclosures when featured sources already surfaced everything).
        if matter.activeVisual != nil {
            if !matter.steps.isEmpty || !remainingSources.isEmpty {
                DisclosureGroup("Details") {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                        if !matter.steps.isEmpty {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                                MatterSectionHeading("Steps")
                                ForEach(matter.steps) { step in
                                    MatterStepRow(step: step)
                                }
                            }
                        }
                        if !remainingSources.isEmpty {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                                MatterSectionHeading("Evidence")
                                ForEach(remainingSources.indices, id: \.self) { i in
                                    MatterEvidenceRow(source: remainingSources[i], formatTime: formatted)
                                }
                            }
                        }
                    }
                    .padding(.top, Metrics.Spacing.s)
                }
                .font(.body15)
                .foregroundStyle(Palette.muted)
            }
        } else {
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
    }

    // MARK: Helpers

    private func closeChip(
        _ matter: Matter, title: String, isDropped: Bool, isPrimary: Bool = false, isMuted: Bool = false
    ) -> some View {
        let id = matter.row.id
        let what = isDropped ? "Drop" : GlanceCopy.close
        return QuietChip(
            title, isMuted: isMuted, isBusy: life.state(of: .matter(id)).isRunning, isPrimary: isPrimary
        ) {
            let target = life.pairedLife
            door?.open(
                .confirm(
                    .init(
                        title: "\(what) \"\(matter.row.name)\"?",
                        message: isDropped
                            ? "Every open step ends as won’t be done, and its to-do items leave your list."
                            : "Every open step ends as done, and its to-do items are ticked.",
                        action: isDropped ? "Drop it" : "Mark done", isDestructive: true
                    ) {
                        let startPairing = cards.pairing
                        Task {
                            await life.closeMatter(id, isDropped: isDropped, for: target)
                            guard startPairing == cards.pairing else { return }
                            await reread()
                        }
                    }), zoom: .system)
        }
        .disabled(life.isOutOfReach)
    }

    private func formatted(_ date: Date) -> String { date.relativeDay(now: life.now(), withTime: true) }

    private func reread() async {
        guard cards.pairing == presentation.pairing else { return }
        guard !PairingStamp(life: presentation.origin, client: presentation.client).isMismatched(life.pairedLife) else {
            return
        }
        let target = presentation.origin.flatMap(URL.init(string:)).map {
            PairingTarget(origin: $0, clientID: presentation.client)
        }
        await life.refreshMatter(presentation.matterId, for: target)
    }
    private func refreshMatter() { Task { await reread() } }

}

private func matterStatusBadge(of matter: Matter) -> (label: String, tint: Color, fill: Color) {
    switch (matter.lifecycle, matter.row.status) {
    case (.closed, _):
        let isDropped: Bool = matter.closed?.ending == .dropped
        return (
            isDropped ? "Dropped" : GlanceCopy.done,
            isDropped ? Palette.muted : Palette.ok,
            isDropped ? Palette.tint : Palette.ok.opacity(Metrics.Opacity.wash)
        )
    case (.closing, _):
        return ("Looks done", Palette.flag, Palette.flag.opacity(Metrics.Opacity.wash))
    case (_, .stuck):
        return ("Stuck", Palette.flag, Palette.flag.opacity(Metrics.Opacity.wash))
    case (_, .moving):
        return ("Moving", Palette.ok, Palette.ok.opacity(Metrics.Opacity.wash))
    case (_, .waitingOnSomeone):
        return (GlanceCopy.waiting, Palette.fg.opacity(Metrics.Opacity.notSent), Palette.tint)
    case (_, .dormant):
        return (GlanceCopy.quiet, Palette.fg.opacity(Metrics.Opacity.notSent), Palette.tint)
    default:
        return (GlanceCopy.matter, Palette.fg.opacity(Metrics.Opacity.notSent), Palette.tint)
    }
}

private func matterDetail(of matter: Matter, formatted: (Date) -> String) -> String? {
    if let closed = matter.closed {
        let ended: String = closed.ending == .dropped ? "Dropped" : GlanceCopy.done
        return "\(ended)\(closed.proof == .owner ? " on your word" : "") · \(formatted(closed.at))"
    }
    if matter.lifecycle == .closing {
        let count: Int = matter.requestsForOwner.count
        if count > 1 {
            return "\(count) items still wait on you below. Review them, or mark done to close."
        }
        if matter.requestsForOwner.contains(where: { $0.draft != nil }) {
            return "Review the final draft below, or mark done to close."
        }
        if count == 1 {
            return "Answer what’s waiting below, or mark done to close."
        }
        return "All steps look complete. Mark done to close."
    }
    if matter.row.status == .stuck, !matter.requestsForOwner.isEmpty, matter.control == .life {
        return "Life can continue once you answer."
    }
    return nil
}
