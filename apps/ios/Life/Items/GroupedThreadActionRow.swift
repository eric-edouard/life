import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Inline or compact expandable row for everyday non-draft thread requests (standalone or inside `CardList`),
/// keeping one stable structural slot across density changes so typed notes, selections, and manual overrides survive.
struct GroupedThreadActionRow: View {
    let ask: RequestThreadItem
    let card: RequestForOwner
    let info: ThreadRequestPresentation.InlineAction
    var plannedMode: ThreadRequestVolume.Mode = .compact
    var isOnTheirMatter = false
    var isSoloOpen = false
    var onDismiss: (() -> Void)?

    @Environment(LifeReachability.self) private var reachability
    @Environment(ThreadRequests.self) private var cards
    @State private var tapped: String?
    @State private var isConfirmingUndo = false
    @State private var inProgress = AskInProgressState()

    private var look: AskLook { AskLook(requestForOwner: card) }
    private var heading: String { look.title(fallback: info.title) }

    private var subtitle: String? {
        if !isOnTheirMatter, let deadline = card.deadline {
            return "Due \(deadline.relativeDay(now: reachability.now()))"
        }
        if let question = info.question, !question.isEmpty { return question }
        if let context = info.context, !context.isEmpty { return context }
        return isOnTheirMatter ? nil : card.shownMatter?.name
    }

    private var shownFace: ItemFace? {
        if let face = look.face {
            if !isOnTheirMatter { return face }
            switch face {
            case .party, .network: return face
            default: return nil
            }
        }
        guard !isOnTheirMatter else { return nil }
        if let key = [card.icon, card.shownMatter?.icon].compactMap(\.self).first(where: LifeIcon.has) {
            return .icon(key)
        }
        return .mark(.bubble)
    }

    private var hasLocalState: Bool {
        cards.activeCardAnswer(ask.ref) != nil || inProgress.ticked != nil || tapped != nil || isConfirmingUndo
    }

    var body: some View {
        GroupedThreadRowShell(
            ask: ask,
            card: card,
            plannedMode: plannedMode,
            defaultExpandGate: info.needsExpansionBeforeApproval,
            isOnTheirMatter: isOnTheirMatter,
            isSoloOpen: isSoloOpen,
            face: shownFace,
            heading: heading,
            subtitle: subtitle,
            verb: isOnTheirMatter ? nil : ThreadRequestPresentation.verb(for: ask, presentation: .inlineAction(info)),
            hasLocalState: hasLocalState,
            onDismiss: onDismiss,
            onCardVersionChanged: {
                cards.cardVersionChanged(ask.ref, cardVersion: card.cardVersion, hasCalendar: card.hasCalendar)
                tapped = nil
                isConfirmingUndo = false
                inProgress = AskInProgressState()
            },
            expandedBody: { context in
                ThreadActionRequestBody(
                    ask: ask,
                    card: card,
                    info: info,
                    rowID: context.rowID,
                    requiresExpandGate: context.requiresExpandGate,
                    isBusy: context.isBusy,
                    rowState: context.rowState,
                    tapped: $tapped,
                    isConfirmingUndo: $isConfirmingUndo,
                    inProgress: $inProgress,
                    isOnTheirMatter: isOnTheirMatter,
                    hidesTitle: context.showsCompactHeader,
                    requestButtonID: context.showsCompactHeader ? nil : AID.askRow(ask.ref),
                    onDismiss: context.showsCompactHeader ? nil : onDismiss
                )
            }
        )
    }
}
