import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// An ask row: inside the Life thread renders as the verb row (cream title, muted detail, trailing verb pill when
/// open; tick and what happened with no strikethrough when settled), and on other surfaces as `ChatLinkRow`.
/// A tap zooms into `CardFullScreenView`, or into his computer's screen when that is all it asks.
struct ItemRow: View {
    let ask: RequestThreadItem
    /// On its matter's page: the row's title is its question (the page's title is the matter's name).
    var isOnTheirMatter = false
    /// True when this is the turn's only open request (draws its verb pill in cream/primary).
    var isSoloOpen = false
    /// Hides it from the chat, on an arrival of several.
    var onDismiss: (() -> Void)?
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.isInThread) private var isInThread
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    @State private var row = UUID()

    private var look: AskLook? { ask.requestForOwner.map(AskLook.init) }

    private var pluginCard: RequestForOwner.PluginCard? {
        ask.requestForOwner?.plugin ?? ask.asked?.plugin
    }

    private var title: String {
        if let pluginCard { return pluginCard.name }
        if let signedIn = ask.autoSignInLine { return signedIn }
        return isOnTheirMatter && !ask.question.isEmpty ? ask.question : look?.title(fallback: ask.title) ?? ask.title
    }

    private var notSentLine: String? {
        ask.requestForOwner.flatMap {
            $0.notSentLine(answer: life.cardActionState(for: $0.ref, version: $0.cardVersion))
        }
    }

    private var subtitle: String? {
        if let pluginCard { return pluginCard.asks == .add ? "New plugin" : "Plugin" }
        if let card = ask.requestForOwner {
            // What went wrong comes before when it is due.
            if let notSentLine { return notSentLine }
            if let deadline = card.deadline {
                return "Due \(deadline.relativeDay(now: life.now()))"
            }
            let reason = card.leadContext(beside: title).map(ThreadNotification.plainPreview(of:))
            if let reason, !reason.isEmpty { return reason }
            let q = card.question.trimmingCharacters(in: .whitespacesAndNewlines)
            if !q.isEmpty && q != title { return q }
            if let matterName = card.shownMatter?.name, !matterName.isEmpty { return matterName }
        }
        return nil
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

    private func openAsk() {
        let screen = cards.isQueued(ask.ref) ? nil : ask.computerScreen(isOutOfReach: life.isOutOfReach)
        door?.open(
            screen.map { .computer(.screen($0)) } ?? .ask(.ref(ask.ref)), zoom: .from(zoomID(row)))
    }

    /// Long press on any row: Later (with its server-chosen return time when `askAgainAt` is present; works online and
    /// offline) or Copy title. Done and Drop live only on the card, where their closure scope shows first (Group 1 Home).
    private var menu: some View {
        RequestRowMenu(ask: ask, copyTitle: title)
    }

    var body: some View {
        let marker = ask.marker(isQueued: cards.isQueued(ask.ref))
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if isInThread && !isOnTheirMatter && !ask.isAnswerable {
                settledThreadRow
            } else if isInThread && !isOnTheirMatter && ask.isAnswerable && marker == .bullet {
                verbThreadRow
            } else {
                ChatLinkRow(
                    title: title,
                    marker: marker,
                    face: face,
                    isFaded: ask.state == .outdated,
                    detail: pluginCard != nil
                        ? (ask.isAnswerable ? subtitle : ThreadRequestPresentation.settledSummary(for: ask))
                        : nil,
                    accessibilityID: AID.askRow(ask.ref),
                    onOpen: openAsk
                )
            }
        }
        .contextMenu { menu }
        .pageZoomSource(zoomID(row))
        // In the thread and on screen, its ref goes with his next words, so Life knows which card he means; an overlay's
        // rows never count.
        .trackThreadCardVisibility(ask.ref, row: row, isInThread: isInThread, cards: cards)
        .id(ask.ref)
    }

    private var verbThreadRow: some View {
        let verb = ThreadRequestPresentation.verb(for: ask, presentation: .row)
        return HStack(spacing: 0) {
            Button(action: openAsk) {
                HStack(alignment: .center, spacing: pluginCard != nil ? Metrics.Spacing.m : Metrics.Spacing.s) {
                    if let pluginCard {
                        ProductTile(
                            product: nil,
                            name: pluginCard.name,
                            size: Metrics.tapTarget,
                            isOn: true,
                            appearance: pluginCard.appearance
                        )
                    } else {
                        ItemDisc(face: face, bare: faceSize)
                            .frame(width: faceSize + 2)
                            .accessibilityHidden(true)
                    }
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(title)
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                            .accessibleLineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                        if let subtitle, !subtitle.isEmpty {
                            Text(subtitle)
                                .font(.line)
                                .foregroundStyle(notSentLine != nil ? Palette.flag : Palette.muted)
                                .accessibleLineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if dynamicTypeSize.isAccessibilitySize {
                            ThreadRequestVerbPill(verb: verb, isPrimary: isSoloOpen)
                                .padding(.top, Metrics.Spacing.xs)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if !dynamicTypeSize.isAccessibilitySize {
                        ThreadRequestVerbPill(verb: verb, isPrimary: isSoloOpen)
                    }
                }
                .padding(.vertical, Metrics.Spacing.content)
                .padding(.leading, Metrics.Spacing.l)
                .padding(.trailing, onDismiss == nil ? Metrics.Spacing.l : 0)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.97))
            .identified(AID.askRow(ask.ref))
            if let onDismiss {
                ThreadRequestDismissButton(ref: ask.ref, action: onDismiss)
                    .padding(.horizontal, Metrics.Spacing.s)
            }
        }
        .threadRequestCard(true)
    }

    /// Settled request in the thread: calm tick and what happened, with no strikethrough on the title.
    @ViewBuilder private var settledThreadRow: some View {
        // Life's own sign-in says it all in its title.
        let summary = ask.autoSignInLine == nil ? ThreadRequestPresentation.settledSummary(for: ask) : nil
        let isUnsure = ask.ownMessage?.isSent == false
        let mark: Glyph.Mark = [.later, .scheduled, .waitingOnSomeone].contains(ask.state) || isUnsure ? .clock : .tick
        if let pluginCard {
            let isAdded = ask.closed?.answer?.options.contains("allow") == true
            let badgeColor = isAdded ? Palette.ok : Palette.muted
            let badgeText = summary ?? UICopy.settled
            Button(action: openAsk) {
                HStack(alignment: .center, spacing: Metrics.Spacing.m) {
                    ProductTile(
                        product: nil,
                        name: pluginCard.name,
                        size: Metrics.tapTarget,
                        isOn: true,
                        appearance: pluginCard.appearance
                    )
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(pluginCard.name)
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                            .accessibleLineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                        if let description = pluginCard.description?.trimmingCharacters(in: .whitespacesAndNewlines),
                            !description.isEmpty
                        {
                            Text(description)
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                                .accessibleLineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if dynamicTypeSize.isAccessibilitySize {
                            pluginSettledBadge(mark: mark, text: badgeText, color: badgeColor)
                                .padding(.top, Metrics.Spacing.xs)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if !dynamicTypeSize.isAccessibilitySize {
                        pluginSettledBadge(mark: mark, text: badgeText, color: badgeColor)
                    }
                }
                .padding(.vertical, Metrics.Spacing.content)
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.97))
            .accessibilityValue(UICopy.settled)
            .identified(AID.askRow(ask.ref))
            .threadRequestCard(true)
        } else {
            Button(action: openAsk) {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    Glyph(mark, size: faceSize)
                        .foregroundStyle(
                            ask.closed?.sent != nil || ask.ownMessage?.isSent == true ? Palette.ok : Palette.muted
                        )
                        .frame(width: faceSize + 2)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(title)
                            .font(.threadBody)
                            .foregroundStyle(Palette.muted)
                            .accessibleLineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                        if let summary, !summary.isEmpty {
                            Text(summary)
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                                .accessibleLineLimit(1)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, Metrics.Spacing.xs)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.97))
            .accessibilityValue(UICopy.settled)
            .identified(AID.askRow(ask.ref))
        }
    }

    private func pluginSettledBadge(mark: Glyph.Mark, text: String, color: Color) -> some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Glyph(mark, size: 15)
                .accessibilityHidden(true)
            Text(text)
                .font(.lineStrong)
                .fixedSize()
        }
        .foregroundStyle(color)
    }
}
