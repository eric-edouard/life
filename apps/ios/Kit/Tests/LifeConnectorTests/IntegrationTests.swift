@testable import LifeWire
import Foundation
import Testing

/// Every integration as Life sends it (`read_integrations.json`, written by the server's tests and read by Life.app
/// too), with fields this build doesn't read (`howFarBack`, `holds`, `backfill`): every group of the server's union.
@Test func whatHeCanTurnOnDecodesAsLifeSendsIt() throws {
    let list = try IntegrationList.parsed(wireText("life/read_integrations.json"))
    #expect(
        list.all.map(\.id) == [
            "ai", "source:notes", "source:gmail", "network:telegram", "pendant", "source:apple-health",
        ])
    #expect(list.all.map(\.group) == [.ai, .sources, .sources, .messaging, .voice, .sources])
    let telegram = list.all[3]
    #expect(telegram.network == "telegram" && !telegram.isWorkingOrConnecting && telegram.state == .waitingOnUser)
    #expect(telegram.requirements.map(\.kind) == ["key", "sign_in"])
    let ai = list.all[0]
    #expect(ai.network == nil && ai.isWorkingOrConnecting && ai.state == .working)
    #expect(list.messaging == [telegram])
    #expect(list.integration("ai") == ai && list.integration("network:telegram") == telegram)
    #expect(list.integration("nothing") == nil)
    #expect(list.parties.isEmpty)
}

@Test func aStateAndAGroupThisBuildDoesNotKnowReadAsUnknown() throws {
    let list = try IntegrationList.parsed(
        #"""
        [{"id":"ai","group":"a_group_to_come","name":"AI","icon":"ai","privacy":"","state":"a_state_to_come",
          "requirements":[]},{"id":"network:signal","group":"messaging","name":"Signal","icon":"signal","privacy":"",
          "state":"waiting_on_user","requirements":[{"kind":"sign_in","with":"network"}]}]
        """#)
    #expect(list.all[0].state == .unknown && list.all[0].group == .unknown)
    #expect(list.all[1].state == .waitingOnUser)
    // A requirement with no `done` sent reads as not said yet.
    #expect(list.all[1].requirements[0].done == nil)
}
