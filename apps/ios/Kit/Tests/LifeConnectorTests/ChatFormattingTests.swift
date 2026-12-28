import Foundation
import LifeWire
import Testing

@Suite("ChatFormatting")
struct ChatFormattingTests {
    private struct FixtureFile: Decodable {
        struct Case: Decodable {
            let id: String
            let syntax: String
            let features: [String]
            let input: String
            let plain: String
        }
        let cases: [Case]
    }

    @Test func sharedFixtureCasesMatchSpec() throws {
        let testFile = URL(fileURLWithPath: #filePath)
        // apps/ios/Kit/Tests/LifeConnectorTests/ChatFormattingTests.swift -> repo root
        let repoRoot =
            testFile
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fixtureURL = repoRoot.appendingPathComponent("fixtures/messaging-formatting-cases.json")
        let data = try Data(contentsOf: fixtureURL)
        let fixture = try JSONDecoder().decode(FixtureFile.self, from: data)
        #expect(!fixture.cases.isEmpty)
        for item in fixture.cases {
            let syntax = ChatFormatting.Syntax(rawValue: item.syntax) ?? .markdown
            #expect(
                ChatFormatting.plainText(item.input, syntax: syntax) == item.plain,
                "Fixture case failed: \(item.id)"
            )
        }
    }

    @Test func chatTakesAndDraftDecodeOptionalFormatting() throws {
        let takesJSON = """
            {"file":true,"mentions":true,"reaction":true,"reply":true,"typing":false,"readReceipts":false,"edit":false,"unsend":false,"formatting":["bold","italic","unordered_list"]}
            """
        let takes = try JSONDecoder().decode(ChatTakes.self, from: Data(takesJSON.utf8))
        #expect(takes.formatting == ["bold", "italic", "unordered_list"])

        let plainTakesJSON = """
            {"file":true,"mentions":false,"reaction":false,"reply":false,"typing":false,"readReceipts":false,"edit":false,"unsend":false}
            """
        let plainTakes = try JSONDecoder().decode(ChatTakes.self, from: Data(plainTakesJSON.utf8))
        #expect(plainTakes.formatting == nil)
    }
}
