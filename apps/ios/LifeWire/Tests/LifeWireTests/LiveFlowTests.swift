import Foundation
import LifeWire
import Testing

@Test func liveFlowDecodesHostAndHelperCollection() throws {
    let json = """
        {
          "sources": [
            {"name":"Photos","group":2,"health":"ok","arrived":7,"hostOnly":false,"collectedOn":"satellite"}
          ],
          "computer":{"name":"This Mac","group":0,"health":"ok","arrived":0,"hostOnly":true},
          "satellite":{"name":"Helper","health":"away"},
          "life":[{"name":"Memory","group":1,"health":"unknown","arrived":0,"hostOnly":true}]
        }
        """
    let flow = try JSONDecoder().decode(LiveFlow.self, from: Data(json.utf8))
    #expect(flow.sources.first?.collectedOn == .satellite)
    #expect(flow.sources.first?.arrived == 7)
    #expect(flow.computer.hostOnly)
    #expect(flow.computer.collectedOn == nil)
    #expect(flow.satellite?.health == .away)
    #expect(flow.life.first?.health == .unknown)
}
