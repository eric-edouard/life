import Foundation
import Glance
import Testing

/// The Mac pushes the Live Activity's whole state as its `content-state` (`@life/push-relay/apns-request`):
/// ActivityKit decodes it with default coding into `LifeActivityState`, so the phone must read exactly what the voice server
/// writes in `fixtures/wire/apns-payloads.json`.
struct LifeActivityPushContractTests {
    static let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "fixtures/wire/apns-payloads.json")

    private struct Payload: Decodable {
        struct APS: Decodable {
            let contentState: LifeActivityState
            enum CodingKeys: String, CodingKey { case contentState = "content-state" }
        }
        let aps: APS
    }

    private func pushed(_ key: String) throws -> LifeActivityState {
        let payloads = try JSONSerialization.jsonObject(with: Data(contentsOf: Self.fixture)) as? [String: Any]
        let data = try JSONSerialization.data(withJSONObject: try #require(payloads?[key]))
        return try JSONDecoder().decode(Payload.self, from: data).aps.contentState
    }

    @Test func aVoiceAskDecodesWithWhatStandsBesideIt() throws {
        let state = try pushed("liveActivity")
        guard case .heyLife(let ask) = state.lead else {
            Issue.record("not a voice ask")
            return
        }
        let start = Date(timeIntervalSince1970: 1_798_000_000)
        #expect(ask.wakes == [.init(start: start, end: start.addingTimeInterval(2.5))])
        #expect(ask.phase == .answering(entry: 4127, step: "Reading the calendar"))
        #expect(ask.asked == "What is on tomorrow")
        // The Mac and the phone name the ask alike, so a pushed activity and the phone's own are one.
        #expect(state.id == SpokenAskState.id(wakeStart: start))
        #expect(state.at == Date(timeIntervalSince1970: 1_798_000_005))
        #expect(state.needs == .face)
        #expect(state.agentCount == 2)
        #expect(
            state.agents == [
                .init(
                    provider: "claudeAgent", doing: "Comparing three quotes", title: "Bike repair", done: 3, total: 5),
                .init(provider: "codex", title: "Trip to Lisbon", isSilent: true),
            ])
        // An older computer's push for the same ask reads the same (#4806).
        let older: LifeActivityState = try pushed("heyLife.activity")
        #expect(older.lead == state.lead)
    }

    @Test func aTypedAskDecodes() throws {
        let state = try pushed("liveActivity.typed")
        #expect(state.id == UUID(uuidString: "0B8F6A52-5D0E-4C1A-9E1F-1C3A2B4D5E6F"))
        #expect(
            state.lead
                == .asked(
                    state: .init(
                        asked: "Book the bike in", phase: .answered(entry: 4128, firstLine: "Booked for Friday."))))
        #expect(LifeActivityPresentation(state).answer == "Booked for Friday.")
    }

    @Test func hisWordsShowUntilAStepReplacesThem() {
        var asking = SpokenAskState(
            wakes: [.init(start: .now, end: .now)], phase: .answering(entry: 1, step: nil), joinsUntil: .now)
        asking.asked = "What is on tomorrow"
        #expect(HeyLifePresentation(asking).subline == "“What is on tomorrow”")
        asking.phase = .answering(entry: 1, step: "Reading the calendar")
        #expect(HeyLifePresentation(asking).subline == "Reading the calendar")
    }

    /// The id the Mac draws for a wake (`activityIdOf(1_798_000_000_000)`, made-up): the phone draws the same, so a
    /// pushed activity and its own are one ask.
    @Test func theAskIdIsTheMacs() {
        let start = Date(timeIntervalSince1970: 1_798_000_000.000_4)
        #expect(SpokenAskState.id(wakeStart: start) == UUID(uuidString: "59357cc1-6eb5-438d-88c2-85fc9484d6c0"))
        #expect(
            SpokenAskState(wakes: [.init(start: start, end: start)], joinsUntil: start).id
                == SpokenAskState.id(wakeStart: start))
    }
}
