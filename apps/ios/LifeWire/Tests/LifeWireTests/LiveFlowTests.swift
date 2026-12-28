import Foundation
import LifeWire
import Testing
import Wire

@Test func liveFlowDecodesHostAndHelperCollection() throws {
    let json = """
        {
          "sources": [
            {"id":"photos","name":"Photos","icon":"photos","line":"7 today","status":"Working","group":2,"health":"ok","arrived":7,"hostOnly":false,"collectedOn":"satellite"}
          ],
          "computer":{"id":"computer","name":"This Mac","icon":"computer","line":"Awake","status":"Working","group":0,"health":"ok","arrived":0,"hostOnly":true,"hostComputer":{"shape":"laptop"}},
          "satellite":{"name":"Helper","health":"away","line":"Away","status":"Offline","state":"offline"},
          "life":[{"id":"memory","name":"Memory","icon":"memory","line":"Up to date","status":"Working","group":1,"health":"future_value","arrived":0,"hostOnly":true}]
        }
        """
    let flow = try JSONDecoder.wire.decode(LiveFlow.self, from: Data(json.utf8))
    #expect(flow.sources.first?.id == "photos")
    #expect(flow.sources.first?.icon == "photos")
    #expect(flow.sources.first?.line == "7 today")
    #expect(flow.sources.first?.status == "Working")
    #expect(flow.sources.first?.collectedOn == .satellite)
    #expect(flow.sources.first?.arrived == 7)
    #expect(flow.computer.hostOnly)
    #expect(flow.computer.collectedOn == nil)
    #expect(flow.computer.hostComputer?.shape == .laptop)
    #expect(flow.satellite?.health == .away)
    #expect(flow.life.first?.health == .unknown)
}
