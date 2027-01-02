import Foundation
import Glance
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import UIKit

/// What the Home Screen widget draws, given from the store's own reads: the cards in Life's order, the next event and the
/// work under way.
extension LifeStore {
    /// The cards that wait on him as this phone knows them now: read, less what he answered, queued or discarded here.
    func publishHomeCards() {
        guard let target = pairedTarget, let read = cards.read.value, let readAt = cards.read.loadedAt else { return }
        let at = now()
        let isGone: (RequestThreadItem) -> Bool = { item in
            let card = self.cards.ask(item.ref)?.requestForOwner ?? item.requestForOwner
            if let card, self.hidden.isCardHidden(card) { return true }
            let isDiscarded =
                card.map { self.isDraftDiscarded($0.ref, cardVersion: $0.cardVersion, options: $0.options) } ?? false
            return self.cards.isQueued(item.ref) || isDiscarded || self.cards.ask(item.ref)?.isAnswerable == false
        }
        let waiting = HomeGlance.waiting(in: read, isGone: isGone) {
            Self.homeCard($0, for: target, now: at)
        }
        homeGlance.publish(for: target, now: at) { $0.cards = .init(readAt: readAt, cards: waiting) }
        if let watchCards = WatchSnapshotBuilder.cards(
            in: read, readAt: readAt, showsHiddenInLife: hidden.showsHiddenInLife, isGone: isGone)
        {
            watch?.updateCards(
                readAt: watchCards.readAt, waitingCount: watchCards.waitingCount, cards: watchCards.cards, now: at)
        } else {
            watch?.clearContent(now: at)
        }
    }

    func publishHomeWork() {
        guard let target = pairedTarget, let work = agentWork.value, let readAt = agentWork.loadedAt else { return }
        let at = now()
        let visible = hidden.hiddenInLife.visibleRunningWork(in: work)
        let lines = visible.map { $0.doing ?? $0.title }
        homeGlance.publish(for: target, now: at) {
            $0.work = .init(readAt: readAt, doing: lines)
        }
        if !hidden.showsHiddenInLife {
            watch?.updateWork(readAt: readAt, doing: WatchSnapshotBuilder.workLines(from: lines), now: at)
        }
    }

    /// The next event of his calendar, at most every ten minutes. A failed read leaves the last one to age.
    func refreshNextEvent() async {
        let asked = now()
        guard let target = pairedTarget, homeGlance.isEventDue(for: target, now: asked),
            case .success(let read)? = await parties.generation.answer({ try await api.readNextCalendarEvent() })
        else { return }
        let at = now()
        let event = read.event.map { HomeGlance.Event(title: $0.title, startsAt: $0.startsAt, location: $0.location) }
        homeGlance.publish(for: target, now: at) {
            $0.nextEvent = .init(readAt: asked, event: event)
        }
        if !hidden.showsHiddenInLife {
            watch?.updateEvent(readAt: asked, event: WatchSnapshotBuilder.event(from: event), now: at)
        }
    }

    /// The reads behind the widget on a push that woke the app: each is published as it ends, since iOS may stop the app
    /// before the others do. Never while he is in the app, whose own reads cover it. Best effort: iOS holds or drops
    /// such pushes as it likes.
    func refreshHomeGlance(atMostEvery least: TimeInterval = 0) async {
        restoreProtectedCachesIfNeeded()
        guard isPaired, UIApplication.shared.applicationState != .active else { return }
        if let read = cards.read.loadedAt, now().timeIntervalSince(read) < least { return }
        // Sparing: a result of his answer that he hasn't seen stays among his notifications.
        async let readCards: Void = refreshItems(sparingResults: true)
        async let readWork: Void = refreshAgentWork()
        async let readEvent: Void = refreshNextEvent()
        _ = await (readCards, readWork, readEvent)
    }

    /// "Later" from the widget, on the Life its card came from and no other.
    func laterFromHome(_ ref: String, stamp: PairingStamp) async {
        restoreProtectedCachesIfNeeded()
        guard let paired = pairedLife, stamp.matches(paired) else { return }
        await later(ref, for: paired)
        // Kept because Life was last out of reach, which may be long over: the app may not open again for hours.
        if cards.isQueued(ref) {
            await refreshItems(sparingResults: true)
            await flushQueued()
        }
    }

    /// Opens the event the widget shows: the way to its place, else his calendar on its day. The place comes from this
    /// phone's own copy, so nothing outside the app picks where he is sent.
    func openNextEvent(forDirections: Bool) async {
        guard let event = pairedTarget.flatMap(homeGlance.nextEvent(for:)) else { return }
        let way = forDirections ? event.directionsURL : nil
        if let url = way ?? event.calendarURL { await UIApplication.shared.open(url) }
    }

    /// Live card answer from the Apple Watch (never queued): re-verifies pairing, live server card state,
    /// non-sensitive filter, `cardVersion`, and untruncated draft send guard before routing through `answer(_:)`.
    func answerFromWatch(_ command: WatchCardAnswer) async -> WatchActionReply {
        restoreProtectedCachesIfNeeded()
        guard let paired = pairedLife else {
            return WatchActionReply(ok: false, outcome: "Not paired", detail: "Open Life on your phone.")
        }
        let isSend = command.action == .send
        let notDone = isSend ? "Not sent" : "Not done"
        guard await refreshItemsChecked(sparingResults: true) == .succeeded else {
            return WatchActionReply(
                ok: false, outcome: notDone,
                detail: isUnknownPhone
                    ? "Your computer doesn’t know this phone. Open Life on your phone."
                    : "Your computer isn’t answering. Open Life on your phone.")
        }
        guard pairedLife?.generation == paired.generation else {
            return WatchActionReply(ok: false, outcome: "Not paired", detail: "Pairing changed.")
        }
        guard let item = cards.read.value?.waiting.first(where: { $0.ref == command.ref }),
            item.isAnswerable, let card = item.requestForOwner, !hidden.isCardHidden(card)
        else {
            return WatchActionReply(ok: false, outcome: "Gone", detail: "This card is no longer waiting.")
        }
        // Hard wall: sensitive cards never execute from the Watch, even on a forged command.
        if WatchSnapshotBuilder.isSensitiveCard(card) {
            return WatchActionReply(ok: false, outcome: "Open phone", detail: "Confirm this on your phone.")
        }
        if command.action != .later, command.cardVersion.isEmpty || card.cardVersion != command.cardVersion {
            return WatchActionReply(ok: false, outcome: "Changed", detail: "It changed. Open Life on your phone.")
        }
        if isSend, !WatchSnapshotBuilder.canSendOnWatch(card) {
            return WatchActionReply(
                ok: false, outcome: "Open phone", detail: "Open Life on your phone to send this.")
        }
        let actionID =
            switch command.action {
            case .send: OwnerRequestNotification.send
            case .reply: OwnerRequestNotification.reply
            case .later: OwnerRequestNotification.later
            }
        guard let request = OwnerRequestNotification.answer(actionID, typed: command.replyText, to: card) else {
            return WatchActionReply(
                ok: false, outcome: "Open phone", detail: "Open Life on your phone to answer this.")
        }
        // Watch taps are never queued.
        let outcome = await answer(request, for: paired, delivery: .sendNow)
        let said = outcome.notificationOutcome(for: card, request: request)
        let ok: Bool =
            if isSend {
                DraftDelivery(outcome) == .sent
            } else if case .succeeded = outcome {
                true
            } else {
                false
            }
        return WatchActionReply(ok: ok, outcome: said.word, detail: said.line)
    }

    /// A card as the widget says it: its own title, and its person, app or icon.
    private static func homeCard(_ request: RequestForOwner, for target: PairingTarget, now: Date) -> HomeGlance.Card {
        let look = AskLook(requestForOwner: request)
        // Words Life is changing are no draft to open yet.
        let draft = request.isRedoing ? nil : request.draft
        let later = RequestThreadItem(requestForOwner: request).rowLongPressLaterEffect(isQueued: false, now: now)
        return HomeGlance.Card(
            ref: request.ref, title: look.title(fallback: request.title), face: homeFace(request, look: look),
            link: OwnerRequestNotification.deepLink(
                ref: request.ref, life: target.origin.absoluteString, client: target.clientID),
            hasDraft: draft != nil, draft: draft?.bubbleWords.joined(separator: " "), deadline: request.deadline,
            canWait: later != nil)
    }

    private static func homeFace(_ request: RequestForOwner, look: AskLook) -> HomeGlance.Card.Face {
        let channel = request.draft?.channel
        switch look.face {
        case .party(let party)?:
            let picture = party.picture?.id
            let isHere = picture.map { FileManager.default.fileExists(atPath: HomeGlance.picture($0).path()) } ?? false
            return .init(
                name: party.name, isOrganization: party.kind == .organization, pictureID: isHere ? picture : nil,
                network: channel)
        case .network(let network)?: return .init(network: network)
        default: break
        }
        if let draft = request.draft {
            return .init(name: request.isRecipientGuessed ? nil : draft.to, network: channel)
        }
        if request.isAboutWho { return .init(icon: "person") }
        return .init(icon: [request.icon, request.shownMatter?.icon].compactMap(\.self).first(where: LifeIcon.has))
    }
}
