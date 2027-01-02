import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// What opens inside the full-screen Matter view (`OutsideThread.matter`) and its History (`OutsideThread.matterHistory`).
struct MatterPresentation: Identifiable {
    let id = UUID()
    let matterId: String
    let title: String?
    let origin: String?
    let client: String?
    let pairing: Int
}

/// Full-screen Matter view: quiet stored name, large DM Sans headline, quiet status line when needed, optional drawing,
/// live open requests ("Needs you"), open pieces ("Also open" / "Still open"), and one row to History.
struct MatterFullScreenView: View {
    let presentation: MatterPresentation
    @Environment(LifeStore.self) private var life
    @Environment(HiddenContentController.self) private var hiddenContent
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ThreadRequests.self) private var cards
    @Environment(ReadStore<Matter>.self) private var matters
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    private var read: ReadState<Matter> { matters[presentation.matterId] }
    private var isLoading: Bool { read.isAwaitingFirstValue && !life.isOutOfReach }
    private var isHiddenInLife: Bool {
        settingsRead.value?.hiddenInLife?.hides(matterID: presentation.matterId) == true
    }

    private var isExplicitlyHiddenInLife: Bool {
        settingsRead.value?.hiddenInLife?.matterIDs.contains(presentation.matterId) == true
    }

    private var knownTitle: String? {
        read.value?.row.name ?? presentation.title.flatMap { $0.isEmpty ? nil : $0 }
    }

    private var actionState: ActionState<ActionProof> { life.state(of: .matter(presentation.matterId)) }
    private var failureReason: String? {
        if case .failed(let err, _) = actionState { err.reason } else { nil }
    }

    var body: some View {
        let menuItems = read.value.map(moreMenuItems(for:)) ?? []
        PageShell(
            isLoading: isLoading,
            hasActions: false,
            hasTrailing: !menuItems.isEmpty,
            trailing: { CardMoreMenu(items: menuItems) },
            content: { pageContent },
            actions: { EmptyView() }
        )
        .task(id: presentation.matterId) { await reread() }
        .onChange(of: cards.read.value?.version) { refreshMatter() }
        .onChange(of: life.isOutOfReach) { _, isOutOfReach in
            if !isOutOfReach, read.value == nil { refreshMatter() }
        }
    }

    @ViewBuilder private var pageContent: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            if knownTitle != nil { heading }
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

    /// Quiet stored name + large DM Sans headline (or the name large when no headline exists), plus the quiet line
    /// only when it has something to say. The name he tapped stands from frame 0 and never jumps.
    private var heading: some View {
        let matter = read.value
        let quiet = matter?.quietLine(
            isHiddenInLife: isHiddenInLife,
            isSaving: actionState.isRunning,
            failureReason: failureReason
        )
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if let matter, matter.showsQuietName {
                Text(matter.row.name)
                    .font(.body15)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            Text(matter?.pageHeadline ?? knownTitle ?? "")
                .font(.settingsTitle)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if let quiet {
                Text(quiet.text)
                    .font(.body15)
                    .foregroundStyle(quiet.isFailure ? Palette.flag : Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Metrics.Spacing.xs)
            }
            if let matter, !matter.annotations.isEmpty {
                PluginAnnotationPills(annotations: matter.annotations) { annotation in
                    door?.open(.plugin(.annotation(annotation)), zoom: .system)
                }
                .padding(.top, Metrics.Spacing.xs)
            }
            if let matter, matter.lifecycle == .closing, matter.requestsForOwner.isEmpty {
                Button("Mark as done") { confirmClose(matter, isDropped: false) }
                    .buttonStyle(.pill(.filled, isBusy: actionState.isRunning))
                    .disabled(life.isOutOfReach || actionState.isRunning)
                    .padding(.top, Metrics.Spacing.m)
            }
        }
        .motion(Motion.standard, value: matter?.activeBriefingHeadline)
        .arrivesAfterLoading(presentation.title == nil ? 1 : nil)
    }

    @ViewBuilder private func matterBody(_ matter: Matter) -> some View {
        if let visual = matter.activeVisual {
            RichVisualView(visual: visual)
                .arrivesAfterLoading(1)
        }

        let refs = cards.withReplacedInView(matter.requestsForOwner.map(\.ref), of: presentation.matterId)
        if !refs.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                sectionHeading("Needs you")
                CardList(
                    rows: CardRow.rows(of: refs, ask: cards.askOnAMatter),
                    isOnTheirMatter: true
                )
            }
            .arrivesAfterLoading(2)
        }

        let parts = matter.briefingParts
        if !parts.isEmpty {
            let hasAnyDay = parts.contains { $0.date != nil }
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                sectionHeading(refs.isEmpty ? "Still open" : "Also open")
                LabelledRows(count: parts.count, hasLabels: hasAnyDay) { n in
                    if let day = parts[n].date {
                        DayNumeral(day: day)
                    } else {
                        Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                    }
                } words: { n in
                    RowWords(title: parts[n].title, text: parts[n].text)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(parts[n].spoken())
                }
            }
            .arrivesAfterLoading(2)
        }

        historyRow
            .arrivesAfterLoading(3)
    }

    private func sectionHeading(_ title: String) -> some View {
        Text(title)
            .font(.heading)
            .foregroundStyle(Palette.muted)
            .padding(.top, Metrics.Spacing.s)
            .accessibilityAddTraits(.isHeader)
    }

    private var historyRow: some View {
        let source = zoomID(zoomScope, "history")
        return Button {
            door?.open(.matterHistory(presentation), zoom: .from(source))
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                Text("History")
                    .font(.body15)
                    .foregroundStyle(Palette.muted)
                Spacer(minLength: 0)
                Glyph(.fold, size: 14)
                    .rotationEffect(.degrees(90))
                    .foregroundStyle(Palette.muted)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .pageZoomSource(source)
    }

    // MARK: ••• Menu

    private func moreMenuItems(for matter: Matter) -> [CardMoreMenu.Item] {
        let id = matter.row.id
        let isOffline = life.isOutOfReach
        let isBusy = actionState.isRunning
        var items: [CardMoreMenu.Item] = []

        if matter.canChangeResponsibility {
            items.append(
                CardMoreMenu.Item(
                    id: "done",
                    label: "Mark as done",
                    effect: nil,
                    isDisabled: isOffline || isBusy
                ) { confirmClose(matter, isDropped: false) }
            )
            items.append(
                CardMoreMenu.Item(
                    id: "hold",
                    label: matter.control == .owner ? "Let Life handle it" : "I’ll handle it",
                    effect: nil,
                    isDisabled: isOffline || isBusy,
                    accessibilityID: AID.matterHold(id)
                ) {
                    let (startPairing, target) = (cards.pairing, life.pairedLife)
                    Task {
                        await life.holdMatter(id, isHis: matter.control != .owner, for: target)
                        guard startPairing == cards.pairing else { return }
                        await reread()
                    }
                }
            )
            if let scope = matter.instructionSubject.own.first {
                items.append(
                    CardMoreMenu.Item(
                        id: "instructions",
                        label: "Instructions",
                        effect: nil,
                        isDisabled: isOffline
                    ) {
                        door?.open(
                            .settings(
                                .ownWords(OwnWords(scope: InstructionScope(scope: scope, name: matter.row.name)))),
                            zoom: .system)
                    }
                )
            }
        }

        items.append(
            CardMoreMenu.Item(
                id: "hide",
                label: isExplicitlyHiddenInLife ? "Show in Life" : PhoneCopy.hideInLife,
                effect: nil,
                isDisabled: isOffline
            ) {
                let target = HiddenInLifeTarget.matter(id: id, name: matter.row.name)
                let hidden = isExplicitlyHiddenInLife
                Task { _ = hidden ? await hiddenContent.show(target) : await hiddenContent.hide(target) }
            }
        )

        if matter.canChangeResponsibility {
            items.append(
                CardMoreMenu.Item(
                    id: "drop",
                    label: "Drop",
                    effect: nil,
                    role: .destructive,
                    isDisabled: isOffline || isBusy
                ) { confirmClose(matter, isDropped: true) }
            )
        }

        return items
    }

    private func confirmClose(_ matter: Matter, isDropped: Bool) {
        let id = matter.row.id
        let target = life.pairedLife
        let title =
            isDropped
            ? "Drop \"\(matter.row.name)\"?"
            : "Mark \"\(matter.row.name)\" as done?"
        door?.open(
            .confirm(
                .init(
                    title: title,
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
