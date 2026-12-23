@testable import LifeWire
import Foundation
import Testing

@Test func everyServerWireDeepLinkRoutesToItsIntendedPageWithoutHeldAsks() throws {
    struct LinkHolder: Decodable { let deepLink: String }
    struct PendingWire: Decodable { let requestsForOwner: [LinkHolder] }
    struct MattersWire: Decodable { let matters: [LinkHolder] }
    struct PeopleWire: Decodable { let people: [LinkHolder] }

    func route(of link: String) -> LifeRefPage? {
        guard let url = URL(string: link),
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
            let ref = items.first(where: { $0.name == "ref" })?.value
        else { return nil }
        let kind = items.first(where: { $0.name == "kind" })?.value
        return LifeRefPage(ref, kind: kind, hasHeldAsk: false)
    }

    let open = try JSONDecoder().decode(
        PendingWire.self, from: Data(wireText("life/read_pending_owner_requests.json").utf8))
    #expect(!open.requestsForOwner.isEmpty)
    for card in open.requestsForOwner {
        #expect(route(of: card.deepLink) == .ask, "A card link misrouted: \(card.deepLink)")
    }

    let matters = try JSONDecoder().decode(MattersWire.self, from: Data(wireText("life/read_matters.json").utf8))
    #expect(!matters.matters.isEmpty)
    for matter in matters.matters {
        #expect(route(of: matter.deepLink) == .matter, "Matter link misrouted: \(matter.deepLink)")
    }

    let people = try JSONDecoder().decode(
        PeopleWire.self, from: Data(wireText("life/read_people_and_organizations.json").utf8))
    #expect(!people.people.isEmpty)
    for person in people.people {
        #expect(route(of: person.deepLink) == .profile, "Person link misrouted: \(person.deepLink)")
    }

    let appointment = try JSONDecoder().decode(
        LinkHolder.self, from: Data(wireText("life/read_life_calendar_appointment.json").utf8))
    #expect(route(of: appointment.deepLink) == .evidence)
}
