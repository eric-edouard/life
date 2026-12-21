import Foundation
import Glance
import Testing

/// The Mac pushes a Hey Life ask's state as a Live Activity's `content-state` (`@life/push-relay/apns-request`):
/// ActivityKit decodes it with default coding into `HeyLifeState`, so the phone must read exactly what the voice server
/// writes in `fixtures/wire/apns-payloads.json`.
struct HeyLifePushContractTests {
    static let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "fixtures/wire/apns-payloads.json")

    private struct Payload: Decodable {
        struct APS: Decodable {
            let contentState: HeyLifeState
            enum CodingKeys: String, CodingKey { case contentState = "content-state" }
        }
        let aps: APS
    }

    @Test func thePushedStateDecodesAsTheAsk() throws {
        let payloads = try JSONSerialization.jsonObject(with: Data(contentsOf: Self.fixture)) as? [String: Any]
        let data = try JSONSerialization.data(withJSONObject: try #require(payloads?["heyLife.activity"]))
        let state = try JSONDecoder().decode(Payload.self, from: data).aps.contentState
        let start = Date(timeIntervalSince1970: 1_798_000_000)
        #expect(state.wakes == [.init(start: start, end: start.addingTimeInterval(2.5))])
        #expect(state.phase == .answering(entry: 4127, step: "Reading the calendar"))
        #expect(state.asked == "What is on tomorrow")
        // The Mac and the phone name the ask alike, so a pushed activity and the phone's own are one.
        #expect(state.id == HeyLifeState.id(wakeStart: start))
        #expect(HeyLifePresentation(state).subline == "Reading the calendar")
    }

    @Test func hisWordsShowUntilAStepReplacesThem() {
        var asking = HeyLifeState(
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
        #expect(HeyLifeState.id(wakeStart: start) == UUID(uuidString: "59357cc1-6eb5-438d-88c2-85fc9484d6c0"))
        #expect(
            HeyLifeState(wakes: [.init(start: start, end: start)], joinsUntil: start).id
                == HeyLifeState.id(wakeStart: start))
    }
}
