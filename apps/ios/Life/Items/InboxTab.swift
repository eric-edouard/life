import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// The Inbox tab: its own `NavigationStack` on the door's `inboxPath`, what waits on him at its root in Life's parts
/// ("Waiting on you", "Questions", "Done, or still on?"), plain headings that scroll with their rows, never pinned.
/// Rows settled this visit stay (`InboxState`), so Undo and Rate are one tap away. Pages pushed from it take the same
/// bottom bar as Life's (`bottomBar`: the field and the tabs); its root takes only the tabs, as Messaging's does.
struct InboxTab<BottomBar: View>: View {
    @ViewBuilder let bottomBar: (OutsideThread?) -> BottomBar
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    /// Parts whose rows past the first few are shown.
    @State private var expanded: Set<OpeningPart> = []

    /// Rows a part shows before "Show N more".
    private static var folded: Int { 5 }

    var body: some View {
        PageRouter(path: Bindable(door).inboxPath) {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                    HostUpdateRow(inSettings: false)
                    OwnerVoiceInvitation()
                    if onboarding.record.isBegun {
                        OnboardingView(isCompactByDefault: true, isInterviewShown: .constant(false))
                    }
                    ForEach(parts, id: \.part) { part($0).transition(Motion.fade) }
                    if parts.isEmpty, cards.read.value != nil, !hostUpdates.showsInInbox {
                        empty
                    }
                }
                .motion(Motion.standard, value: parts)
                .frame(maxWidth: Metrics.cardReadingWidth, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.leading, Metrics.Spacing.l)
                .padding(.trailing, hasTrailingSideBar ? Metrics.Spacing.xs : Metrics.Spacing.l)
                .padding(.vertical, Metrics.Spacing.m)
            }
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .refreshes(underLargeTitle: true) { await life.refreshInbox() }
            .background(Palette.bg.ignoresSafeArea())
            .environment(\.isInThread, false)
            .toastsUnderHeader()
            .environment(\.isTopLayer, door.isTopLayer(nil, in: .inbox))
            .navigationTitle(GlanceCopy.inbox)
            .navigationBarTitleDisplayMode(.large)
            .modifier(PhoneControls(scope: "inbox"))
            .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { CompactTabsSlot() }
            .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                OverlayPage(door: door, page: page)
                    .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { bottomBar(page.what) }
            }
        }
    }

    /// Life's parts without the drafts he just discarded: gone at his tap, back on his Undo.
    private var parts: [InboxState.Part] {
        cards.inbox.parts.compactMap { part in
            let rows = part.rows.filter { row in
                guard case .ask(let ref) = row, let card = cards.ask(ref)?.requestForOwner else { return true }
                return !life.isDraftDiscarded(ref, cardVersion: card.cardVersion, options: card.options)
            }
            return rows.isEmpty ? nil : InboxState.Part(part: part.part, says: part.says, rows: rows)
        }
    }

    private func part(_ part: InboxState.Part) -> some View {
        let isFoldable = part.part != .now && part.rows.count > Self.folded
        let isExpanded = !isFoldable || expanded.contains(part.part)
        let rows = isExpanded ? part.rows : Array(part.rows.prefix(Self.folded))
        let hidden = part.rows.count - rows.count
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(title(of: part))
                .font(.threadBody)
                .fontWeight(.semibold)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            CardList(
                rows: rows,
                sections: part.part == .done ? doneSubsections(of: rows) : nil,
                more: hidden,
                showMore: { expanded.insert(part.part) },
                showLess: isFoldable && isExpanded ? { expanded.remove(part.part) } : nil
            )
        }
    }

    private func title(of part: InboxState.Part) -> String {
        switch part.part {
        case .now: "Waiting on you"
        case .questions: "Questions"
        case .done: "Done, or still on?"
        case .unknown: part.says
        }
    }

    /// "Done, or still on?" in two: "Looks done" (an ending check), then "Still open" (`InboxDoneGroup`).
    private func doneSubsections(of rows: [CardRow]) -> [CardList.Subsection]? {
        let groups = InboxDoneGroup.groups(of: rows) { cards.ask($0)?.requestForOwner?.group == .ending }
        guard !groups.isEmpty else { return nil }
        return groups.map { group in
            CardList.Subsection(
                title: group.kind == .looksDone ? PhoneCopy.looksDone : PhoneCopy.stillOpen, rows: group.rows)
        }
    }

    private var empty: some View {
        Text(GlanceCopy.nothingWaitingOnYou)
            .font(.threadBody)
            .foregroundStyle(Palette.muted)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.top, Metrics.Spacing.xl)
            .appears(Motion.fade)
    }
}
