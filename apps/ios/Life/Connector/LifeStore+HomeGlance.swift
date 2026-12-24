import Foundation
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
        let waiting = HomeGlance.waiting(in: read) { item in
            let card = cards.ask(item.ref)?.requestForOwner ?? item.requestForOwner
            if let card, isCardHiddenInLife(card) { return true }
            let isDiscarded =
                card.map { isDraftDiscarded($0.ref, cardVersion: $0.cardVersion, options: $0.options) } ?? false
            return cards.isQueued(item.ref) || isDiscarded || cards.ask(item.ref)?.isAnswerable == false
        } make: {
            Self.homeCard($0, for: target, now: at)
        }
        homeGlance.publish(for: target, now: at) { $0.cards = .init(readAt: readAt, cards: waiting) }
    }

    func publishHomeWork() {
        guard let target = pairedTarget, let work = agentWork.value, let readAt = agentWork.loadedAt else { return }
        let hiddenMatters = hiddenInLife.matterIDs
        let visible = work.running.filter { $0.matter.map { !hiddenMatters.contains($0) } ?? true }
        homeGlance.publish(for: target, now: now()) {
            $0.work = .init(readAt: readAt, doing: visible.map { $0.doing ?? $0.title })
        }
    }

    /// The next event of his calendar, at most every ten minutes. A failed read leaves the last one to age.
    func refreshNextEvent() async {
        let asked = now()
        guard let target = pairedTarget, homeGlance.isEventDue(for: target, now: asked),
            case .success(let read)? = await parties.generation.answer({ try await api.readNextCalendarEvent() })
        else { return }
        homeGlance.publish(for: target, now: now()) {
            $0.nextEvent = .init(
                readAt: asked,
                event: read.event.map { .init(title: $0.title, startsAt: $0.startsAt, location: $0.location) })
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

    /// A card as the widget says it: its own title, and its person, app or icon.
    private static func homeCard(_ request: RequestForOwner, for target: PairingTarget, now: Date) -> HomeGlance.Card {
        let look = AskLook(requestForOwner: request)
        // Words Life is changing are no draft to open yet.
        let draft = request.isRedoing || request.wroteSince != nil ? nil : request.draft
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
