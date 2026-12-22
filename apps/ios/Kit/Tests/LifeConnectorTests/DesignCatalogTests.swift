@testable import LifeCache
@testable import LifeReadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Testing

@Test func designCatalogRejectsBadOrIncompatibleValues() throws {
    var basics = DesignCatalog.builtIn.basics
    #expect(basics["greeting.size"] == "48")
    #expect(basics["answer.heading2.size"] == "32")
    #expect(basics["answer.heading3.size"] == "24")

    func wire(_ values: [String: String]) throws -> String {
        String(
            decoding: try JSONSerialization.data(withJSONObject: ["version": "test", "basics": values]), as: UTF8.self)
    }
    basics["answer.body.size"] = "26"
    basics["owner.background"] = "#ABCDEF/#123456"
    let read = try DesignCatalog.parsed(wire(basics))
    #expect(read.number("answer.body.size") == 26)
    #expect(read.isUnchanged(by: #"{"version":"test","unchanged":true}"#))
    for value in ["99", "NaN", "", "0x20"] {
        basics["answer.body.size"] = value
        #expect(throws: (any Error).self) { try DesignCatalog.parsed(wire(basics)) }
    }
    basics["answer.body.size"] = "21"
    basics["owner.background"] = "#ABCDEF"
    #expect(throws: (any Error).self) { try DesignCatalog.parsed(wire(basics)) }
    basics["owner.background"] = "none"
    basics.removeValue(forKey: "owner.alignment")
    #expect(throws: (any Error).self) { try DesignCatalog.parsed(wire(basics)) }
}

@Test func aFailedOrBadReadOfTheDesignCatalogKeepsTheLastGoodValues() throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "design-\(UUID())"))
    defer { cache.clear() }
    let key = DesignCatalog.cacheKey(clientID: "client-a")
    var basics = DesignCatalog.builtIn.basics
    basics["answer.body.size"] = "26"
    cache.store(
        String(
            decoding: try JSONSerialization.data(withJSONObject: ["version": "1", "basics": basics]),
            as: UTF8.self), key: key)

    // Cold start with another pairing never reads this one's catalog.
    #expect(cache.load(DesignCatalog.cacheKey(clientID: "client-b")) == nil)
    // A cold start, and every read that answers: what was kept.
    let kept = try #require(cache.load(key))
    var read = ReadState<DesignCatalog>()
    read.apply(.succeeded(try DesignCatalog.parsed(kept.text), kept.at))
    #expect(read.value?.number("answer.body.size") == 26)

    // A read that answers values this build cannot use is refused, and what was kept is still the good one.
    let outOfBounds = String(
        decoding: try JSONSerialization.data(
            withJSONObject: ["version": "1", "basics": basics.merging(["answer.body.size": "99"]) { _, new in new }]),
        as: UTF8.self)
    #expect(throws: (any Error).self) { try DesignCatalog.parsed(outOfBounds) }
    #expect(try DesignCatalog.parsed(#require(cache.load(key)).text).number("answer.body.size") == 26)

    // A read that fails, and one out of reach, leave the last good one on screen as stale.
    for failure in [MCPError.unreachable, .unreadable] {
        read.apply(.started)
        read.apply(.failed(failure))
        #expect(read.value?.number("answer.body.size") == 26)
        #expect(read.shown().onScreen?.number("answer.body.size") == 26)
    }
}

@Test func theServedCatalogDecodesBasicsFromTheWireFixture() throws {
    // The shape Life serves, as its own wire fixture wrote it.
    let served = try DesignCatalog.parsed(try wireText("life/read_design_catalog.json"))
    #expect(served.value("greeting.size") == "48")
    #expect(served.value("owner.alignment") == "right")
    // Legacy cached payloads that still carry removed A2UI fields remain decodable.
    let legacy = """
        {"version":"v","blocks":2,"basics":\(try wireText("life/read_design_catalog.json").componentsBasics),
         "components":{"place":{"a2ui":[]}},"draft":{"place":{"a2ui":[]}}}
        """
    #expect(try DesignCatalog.parsed(legacy).value("greeting.size") == "48")
}

private extension String {
    /// The `basics` object of a served catalog, as the tests above reuse it.
    var componentsBasics: String {
        guard let data = data(using: .utf8),
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let basics = json["basics"], let out = try? JSONSerialization.data(withJSONObject: basics)
        else { return "{}" }
        return String(decoding: out, as: UTF8.self)
    }
}
