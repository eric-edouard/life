import Foundation
import Testing

@testable import LifeConnector

/// Two integrations as Life sends them: a network he signs in to from the phone, and the voice engine.
private let wire = #"""
    [{"id":"network:line","group":"messaging","name":"LINE","icon":"line","privacy":"Chats stay on your Mac.","state":"off",
      "requirements":[{"kind":"sign_in","with":"network","done":false}],"value":{"answer":"a","ask":"b"}},
     {"id":"voice","group":"voice","name":"Voice","icon":"voice","privacy":"Speech becomes text here.","state":"working",
      "requirements":[],"value":{"answer":"a","ask":"b"},"aFieldThisBuildDoesNotKnow":true}]
    """#

@Test func whatHeCanTurnOnDecodesAsLifeSendsIt() throws {
    let list = try IntegrationList.parsed(wire)
    #expect(list.all.map(\.id) == ["network:line", "voice"])
    let line = list.all[0]
    #expect(line.network == "line" && line.isSignedInFromPhone && !line.isOn)
    #expect(line.requirements.map(\.kind) == ["sign_in"] && line.requirements[0].done == false)
    let voice = list.all[1]
    #expect(voice.network == nil && !voice.isSignedInFromPhone && voice.isOn)
    #expect(voice.state == .working && voice.group == .voice)
    #expect(list.messaging == [line])
    #expect(list.integration("voice") == voice && list.integration("network:line") == line)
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
