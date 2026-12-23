import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

private let ios = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

private struct Row: Decodable {
    struct Choice: Decodable { let value: String? }
    let key: String
    let choices: [Choice]?

    private enum CodingKeys: CodingKey { case key, choices }

    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        key = try values.decode(String.self, forKey: .key)
        // Only ids matter here: a row whose choices are numbers has none.
        choices = try? values.decodeIfPresent([Choice].self, forKey: .choices)
    }
}

/// Every source and memory AI Life's server offers, from its own settings rows, so one it adds fails here until it has
/// its mark.
private func served(_ key: String) throws -> [String] {
    let file = ios.appending(path: "../server/src/wire/settings/setting-rows.json").standardized
    let rows = try JSONDecoder().decode([Row].self, from: Data(contentsOf: file))
    return try #require(rows.first { $0.key == key }?.choices).compactMap(\.value)
}

private func luminance(_ hex: UInt32) -> Double {
    let linear = [hex >> 16 & 0xFF, hex >> 8 & 0xFF, hex & 0xFF].map { channel in
        let part = Double(channel) / 255
        return part <= 0.03928 ? part / 12.92 : pow((part + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

@Test func everySourceAndAILifeServesHasItsMark() throws {
    let sources = try served("sources")
    #expect(sources.count > 20)
    for id in sources + (try served("engine")) + [
        "claudeAgent", "antigravity", "pi", "opencode", "cursor", "kiro", "grok",
    ] {
        #expect(KnownProduct(id: id) != nil, "\(id) would be a letter")
    }
}

@Test(arguments: KnownProduct.allCases)
func aKnownProductHasAnAssetAndReadsOnItsTile(product: KnownProduct) {
    if let asset = product.asset {
        let kept =
            ["Life/Marks.xcassets/\(asset).imageset", "Shared/ProviderMarks.xcassets/\(asset).imageset"]
            + ["Shared/ProviderMarks.xcassets/\(asset).symbolset"]
        #expect(kept.contains { FileManager.default.fileExists(atPath: ios.appending(path: $0).path) }, "\(asset)")
    } else {
        #expect([.life, .pendant, .toldLife, .agentReports].contains(product), "only Life's own have no asset")
    }
    let (mark, well) = (product.color, KnownProduct.well)
    for (mark, well) in [(mark.dark, well.dark), (mark.light, well.light)] {
        let lights = [luminance(mark), luminance(well)].sorted()
        #expect((lights[1] + 0.05) / (lights[0] + 0.05) >= 3, "\(String(mark, radix: 16)) on its tile")
    }
}

@Test func anUnknownProductStaysALetter() {
    #expect([nil, "", "someday", "Claude"].allSatisfy { KnownProduct(id: $0) == nil })
    #expect(
        KnownProduct(appName: "Claude Code (life)") == .claude && KnownProduct(appName: "allmodels.io") == .allModels)
    #expect(["Life", "Life for iPhone", "Life for Android"].allSatisfy { KnownProduct(appName: $0) == .life })
    for name in ["Life Coach", "Life 360", "Claude Martin", "Lifeline", "Travel planner", ""] {
        #expect(KnownProduct(appName: name) == nil, "\(name) is not ours to mark")
    }
    #expect(KnownProduct(host: "accounts.google.com") == .google && KnownProduct(host: "GitHub.com") == .github)
    #expect(["google.com.example", "notgoogle.com", "example.com"].allSatisfy { KnownProduct(host: $0) == nil })
}

@Test func anAccountIsWhatRunsItWhateverHeCallsIt() throws {
    let text = """
        {"at":"2026-12-21T12:00:00Z","memory":{"provider":"OpenRouter","engine":"openrouter"},
         "askLife":{"effective":"Work · Big","configured":"","source":"custom","instanceId":"a"},
         "agents":{"effective":"Work · Big","configured":"","instanceId":"a"},
         "accounts":[{"instanceId":"a","driver":"codex","label":"Work","checkedAt":"2026-12-21T12:00:00Z","windows":[]}]}
        """
    let overview = try JSONDecoder.wire.decode(AIAccountsOverview.self, from: Data(text.utf8))
    #expect(overview.product(ofAccount: AccountShare.memoryID, named: "OpenRouter") == .openRouter)
    #expect(overview.product(ofAccount: "a", named: "Work") == .chatgpt)
    #expect(overview.product(ofAccount: "gone", named: "Work") == nil)
}

@Test func anAgentOnASecondAccountShowsThatAccountsMark() throws {
    let text = """
        {"at":"2026-12-21T12:00:00Z","memory":{"provider":"OpenRouter","engine":"openrouter"},
         "askLife":{"effective":"","configured":"","source":"custom"},"agents":{"effective":"","configured":""},
         "accounts":[{"instanceId":"codex_a1b2c3","driver":"codex","label":"Work","checkedAt":"2026-12-21T12:00:00Z","windows":[]}]}
        """
    let overview = try JSONDecoder.wire.decode(AIAccountsOverview.self, from: Data(text.utf8))
    let choices = try JSONDecoder.wire.decode(
        [AgentChoice].self,
        from: Data(
            """
            [{"instanceId":"codex_a1b2c3","label":"Work","models":[]},{"instanceId":"x","label":"Claude","models":[]}]
            """.utf8))
    #expect(KnownProduct(runtime: "codex_a1b2c3", choices: choices, overview: overview) == .chatgpt)
    // Before the settings are read, or for an account they don't list: the id, then the account's name.
    #expect(KnownProduct(runtime: "codex_a1b2c3", choices: choices, overview: nil) == .chatgpt)
    #expect(KnownProduct(runtime: "claudeAgent_0123456789ab", choices: choices, overview: overview) == .claude)
    #expect(overview.product(ofAccount: "codex_0123456789ab", named: "Claude") == .chatgpt)
    #expect(KnownProduct(id: "someday_0123456789ab") == nil && KnownProduct(id: "_codex") == nil)
    #expect(KnownProduct(runtime: "claudeAgent", choices: choices, overview: nil) == .claude)
    #expect(KnownProduct(runtime: "x", choices: choices, overview: nil) == .claude)
}

@Test func eachColumnOfTheMapEndsAtItsLastIcon() {
    #expect(DataSource.mapColumns(0).isEmpty)
    #expect(DataSource.mapColumns(1) == [0] && DataSource.mapColumns(8) == Array(0..<8))
    // 5 and 4, then 7, 7 and 6: the last column ends a row above.
    #expect(DataSource.mapColumns(9) == [5, 6, 7, 8, 4])
    #expect(DataSource.mapColumns(20) == [14, 15, 16, 17, 18, 19, 13])
    for count in 1...60 {
        let columns = DataSource.mapColumns(count)
        #expect(columns.count <= 8 && columns.sorted() == Array(count - columns.count..<count), "\(count)")
        #expect(columns.enumerated().allSatisfy { $1 % columns.count == $0 }, "\(count)")
    }
}
