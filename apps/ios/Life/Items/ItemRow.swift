import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// An ask as a text-first link in the thread (`ChatLinkRow`: its state's dot, the title and its inline chevron);
/// a tap zooms into `CardFullScreenView`, or into his computer's screen when that is all it asks.
struct ItemRow: View {
    let ask: RequestThreadItem
    /// On its matter's page: the row's title is its question (the page's title is the matter's name).
    var isOnTheirMatter = false
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.isInThread) private var isInThread
    @State private var row = UUID()

    private var look: AskLook? { ask.requestForOwner.map(AskLook.init) }

    private var title: String {
        isOnTheirMatter && !ask.question.isEmpty ? ask.question : look?.title(fallback: ask.title) ?? ask.title
    }

    /// What a tap opens: the app its draft goes through, a person to confirm, its own icon, its matter's, else a bubble.
    private var face: ItemFace {
        guard let ownerRequest = ask.requestForOwner else { return .mark(.bubble) }
        if let draft = ownerRequest.draft { return draft.channel.map { .network($0) } ?? .mark(.bubble) }
        if ownerRequest.isAboutWho { return .mark(.person) }
        if let key = [ownerRequest.icon, ownerRequest.shownMatter?.icon].compactMap(\.self).first(where: LifeIcon.has) {
            return .icon(key)
        }
        return .mark(.bubble)
    }

    /// Long press on any row: Later (with its server-chosen return time when `askAgainAt` is present; works online and
    /// offline) or Copy title. Done and Drop live only on the card, where their closure scope shows first (Group 1 Home).
    @ViewBuilder private var menu: some View {
        if let laterEffect = ask.rowLongPressLaterEffect(isQueued: cards.isQueued(ask.ref), now: life.now()) {
            Button {
                let target = life.pairedLife
                Task { await life.later(ask.ref, for: target) }
            } label: {
                Text(UICopy.later)
                Text(laterEffect)
            }
        }
        Button(PhoneCopy.copyTitle) {
            UIPasteboard.general.string = title
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ChatLinkRow(
                title: title,
                marker: ask.marker(isQueued: cards.isQueued(ask.ref)),
                face: face,
                isFaded: ask.state == .outdated,
                accessibilityID: AID.askRow(ask.ref)
            ) {
                // All it asks is on his computer: the tap goes straight there.
                let screen = cards.isQueued(ask.ref) ? nil : ask.computerScreen(isOutOfReach: life.isOutOfReach)
                door?.open(
                    screen.map { .computerScreen($0) } ?? .ask(.ref(ask.ref)), zoom: .from(zoomID(row)))
            }
            .contextMenu { menu }
            .pageZoomSource(zoomID(row))
        }
        // In the thread and on screen, its ref goes with his next words, so Life knows which card he means; an overlay's
        // rows never count.
        .onScrollVisibilityChange(threshold: 0.5) { if isInThread { cards.show(ask.ref, row: row, isShown: $0) } }
        .onDisappear { if isInThread { cards.show(ask.ref, row: row, isShown: false) } }
        .id(ask.ref)
    }
}
