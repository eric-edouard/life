@testable import LifeWire
import Foundation
import Testing

import Wire

private func decoded<V: Decodable>(_ type: V.Type, _ text: String) throws -> V {
    try JSONDecoder.wire.decode(type, from: Data(text.utf8))
}

private let britain = Locale(identifier: "en_GB")

/// `read_model_spending` as the page lists it: billed by provider with its share, his plans apart in tokens, the kinds in the
/// page's order (the agents in tokens, never dollars), the matters Life worked on most opening their page. Never an
/// agent's own row (his correction, 22 Nov): the page is what Life costs.
@Test func theSpendingPageListsBilledAndPlansApart() throws {
    let spending: ModelSpending = try decoded(ModelSpending.self, wireText("life/read_model_spending.json"))
    #expect(spending.month.amount == 0.403)
    #expect(spending.byProvider.first { $0.provider == .claude }?.meteredUsageCost == nil)
    #expect(spending.byProvider.first { $0.provider == .claude }?.estimatedListPriceCost?.amount == 1.5)
    #expect(SpendWords.knownCost(8.956, complete: false) == "At least $8.95")
    #expect(spending.monthName(locale: britain) == "February")
    #expect(spending.dayLabel("2020-02-03", locale: britain) == "3 Feb")
    let sections: [SpendSection] = spending.sections
    #expect(
        sections.map(\.label) == [
            "Metered usage by provider", "Plans", "By kind, this month", "Matters Life worked on most",
        ])
    let billed = sections[0].lines
    #expect(billed.map(\.title) == ["OpenRouter", "ElevenLabs", "Apify", "Web search"])
    #expect(billed.map(\.value) == ["$0.25", "At least $0.10", "$0.05", "< $0.01"])
    #expect(billed.map(\.detail) == [nil, "Incomplete cost data", nil, nil])
    #expect(abs((billed[0].share ?? 0) - 0.25 / 0.403) < 0.001)
    #expect(sections[1].lines == [SpendLine(title: "Claude", value: "0.5 M tokens", detail: "≈ $2 at list price")])
    #expect(sections[2].lines.map(\.title) == ["The night", "Work on your matters", "Web search", "Apify", "Voice"])
    #expect(sections[2].lines.map(\.value) == ["$0.25", "0.5 M tokens", "< $0.01", "At least $0.05", "At least $0.10"])
    #expect(
        sections[2].lines.map(\.detail)
            == [
                nil, "≈ $2 at list price, not billed", "for your matters", "Voice or Apify costs pending",
                "Voice or Apify costs pending",
            ])
    #expect(sections[3].lines.map(\.detail) == ["$0.01 metered, ≈ $4 at list price, not billed"])
    #expect(sections[3].lines.map(\.opens) == ["matter_000000000001"])
}

/// The page names no agent anywhere (his correction, 22 Nov): no section for them, no row opening one, and the tools his
/// agents use are billed rows like any provider.
@Test func theSpendingPageNeverNamesAgents() throws {
    let spending: ModelSpending = try decoded(ModelSpending.self, wireText("life/read_model_spending.json"))
    let sections: [SpendSection] = spending.sections
    #expect(sections.count == 4)
    #expect(sections.map(\.label).allSatisfy { !$0.contains("gent") })
    #expect(SpendKind.allCases.allSatisfy { !$0.name.contains("gent") })
    let billed = sections[0].lines.map(\.title)
    #expect(billed.contains("Web search") && billed.contains("Apify"))
}

/// A month's read of these kinds and providers, and nothing else, as the page's lines.
private func lines(_ kinds: String, providers: String = "[]", unsettled: Int = 0) throws -> [SpendLine] {
    let zero = #"{"amount":0,"basis":"billed","currency":"USD"}"#
    return try decoded(
        ModelSpending.self,
        #"{"today":\#(zero),"month":\#(zero),"days":[],"byKind":\#(kinds),"byProvider":\#(providers),"unsettled":\#(unsettled),"topMatters":[],"observedAt":"2026-11-18T10:00:00.000Z"}"#
    ).sections.flatMap(\.lines)
}

/// The Mac's own models are one row at $0, naming what ran there.
@Test func theMacsModelsAreOneRow() throws {
    let free = #""billed":{"amount":0,"basis":"billed","currency":"USD"},"reported":true"#
    let mac = try lines("[]", providers: #"[{"provider":"describer",\#(free)},{"provider":"apple",\#(free)}]"#)
    #expect(
        mac == [SpendLine(title: "On your computer", value: "$0", detail: "Photos, the arrival reader", isZero: true)])
}

/// What the read doesn't know is said: an older Life's agents row has no list price (their tokens alone, never "≈ $0"),
/// a plan's unpriced turn makes theirs a floor, and Voice work not settled shows before any of it settled.
@Test func spendingSaysWhatItDoesNotKnow() throws {
    #expect(
        try lines(#"[{"kind":"agents","tokens":500000}]"#) == [
            SpendLine(title: "Work on your matters", value: "0.5 M tokens", detail: "Not billed")
        ])
    let price = #""equivalent":{"amount":1.2,"basis":"equivalent","currency":"USD"}"#
    let plans = #"[{"provider":"codex",\#(price),"tokens":500000,"reported":false}]"#
    let agents = #"[{"kind":"agents","tokens":500000,\#(price)}]"#
    #expect(
        try lines(agents, providers: plans).last?.detail
            == "At least $1.20 at list price, incomplete cost data")
    let voice = SpendLine(title: "Voice or Apify", value: "Cost unavailable", detail: "2 not settled yet")
    #expect(try lines("[]", unsettled: 2) == [voice])
}

@Test func spendingsFiguresReadAsTheFramesSayThem() {
    #expect([0, 0.001, 8.956, 1234.5].map(SpendWords.dollars) == ["$0", "< $0.01", "$8.96", "$1,234.50"])
    #expect([640, 12_400, 4_120_000].map(SpendWords.tokens) == ["640 tokens", "12 k tokens", "4.1 M tokens"])
}

/// The agent's and the matter's quiet last lines: none for nothing spent, a session's start and plan named, a turn
/// without its usage said.
@Test func anAgentsAndAMattersSpendingLines() throws {
    let agents = try decoded(RegisteredAgents.self, wireText("life/read_registered_agents.json"))
    #expect(agents.agents[0].spending?.provider == .claude)
    #expect(agents.agents[0].spendingLine() == nil)
    var wire = try #require(
        JSONSerialization.jsonObject(with: Data(wireText("life/read_registered_agents.json").utf8)) as? [String: Any])
    var rows = try #require(wire["agents"] as? [[String: Any]])
    rows[0]["spending"] = [
        "tokens": 2_200_000, "reported": true, "provider": "claude", "since": "2026-11-14T10:00:00.000Z",
        "equivalent": ["amount": 30.2, "basis": "equivalent", "currency": "USD"],
    ]
    wire["agents"] = rows
    let spent = try decoded(
        RegisteredAgents.self, String(decoding: JSONSerialization.data(withJSONObject: wire), as: UTF8.self))
    #expect(
        spent.agents[0].spendingLine(locale: britain, timeZone: .gmt)
            == "This session, since 14 Nov: 2.2 M tokens on Claude, ≈ $30 at list price, not billed")
    let matter = try decoded(Matter.self, wireText("life/read_matter.json"))
    #expect(matter.spending?.tokens == 0 && matter.spendingLine == nil)
    let none = #""equivalent":{"amount":0,"basis":"equivalent","currency":"USD"}"#
    let unreported = try decoded(TokenSpending.self, #"{"tokens":0,"reported":false,\#(none)}"#)
    #expect(unreported.words() == "0 tokens, Cost unavailable")
}

@Test internal func meteredAndPlanUsageRemainSeparate() throws {
    let mixed: TokenSpending = try decoded(
        TokenSpending.self, #"{"tokens":42,"reported":true,"billed":{"amount":2},"equivalent":{"amount":3}}"#)
    #expect(mixed.words() == "42 tokens, $2.00 metered, ≈ $3 at list price, not billed")
    let charge: TokenSpending = try decoded(
        TokenSpending.self, #"{"tokens":0,"reported":true,"billed":{"amount":2},"equivalent":{"amount":0}}"#)
    #expect(charge.hasUsage && charge.words() == "0 tokens, $2.00 metered")
}

@Test internal func missingChargesDoNotClaimZero() throws {
    let kinds: String =
        #"[{"kind":"web_search","billed":{"amount":0}},{"kind":"voice","billed":{"amount":2}},{"kind":"night","billed":{"amount":0}}]"#
    let providers: String =
        #"[{"provider":"web_search","billed":{"amount":0},"reported":false},{"provider":"elevenlabs","billed":{"amount":2},"reported":false}]"#
    let rows: [SpendLine] = try lines(kinds, providers: providers)
    #expect(rows.suffix(3).map(\.value) == ["$0", "Cost unavailable", "At least $2.00"])
    #expect(rows.suffix(3).map(\.isZero) == [true, false, false])
}

@Test internal func missingMeteredPriceKeepsAgentAndMatterCostsUncertain() throws {
    let providers: String = #"[{"provider":"openrouter","reported":false,"billed":{"amount":0}}]"#
    for (amount, expected) in [(0, "Cost unavailable"), (3, "At least $3.00 at list price, incomplete cost data")] {
        let usage: String = #""tokens":42,"equivalent":{"amount":\#(amount)}"#
        let session: TokenSpending = try decoded(TokenSpending.self, #"{\#(usage),"reported":false}"#)
        #expect(session.words(on: "OpenRouter") == "42 tokens on OpenRouter, " + expected)
        #expect(session.words() == "42 tokens, " + expected)
        let categories: [SpendLine] = try lines(#"[{"kind":"agents",\#(usage)}]"#, providers: providers)
        #expect(categories.last?.detail == expected)
    }
    #expect(try lines(#"[{"kind":"agents","tokens":42}]"#, providers: providers).last?.detail == "Cost unavailable")
}
