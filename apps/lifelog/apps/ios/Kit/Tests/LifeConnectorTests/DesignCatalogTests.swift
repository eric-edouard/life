import Foundation
import LifeConnector
import Testing

@Test func designCatalogRejectsBadOrIncompatibleValues() throws {
    var basics = DesignCatalog.builtIn.basics
    #expect(basics["greeting.size"] == "64")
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
