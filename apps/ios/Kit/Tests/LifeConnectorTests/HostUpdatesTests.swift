import Foundation
@testable import LifeReadState
import LifeTransport
import LifeWire
import Testing

private func snapshot(_ phase: String, _ current: String = "1.0.0", deferred: Bool = false) throws -> HostUpdate {
    let json = """
        {"platform":"windows","phase":"\(phase)","current":"\(current)","target":"2.0.0",
        "offerId":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee","deferred":\(deferred)}
        """
    return try JSONDecoder().decode(HostUpdate.self, from: Data(json.utf8))
}

@MainActor @Test func hostUpdateNeedsExplicitProofAcrossRelaunch() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "one", generation: 1)
    let updates = HostUpdates(defaults: defaults)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in throw URLError(.timedOut) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in
        Issue.record("duplicate approval")
        return .received
    }
    let reopened = HostUpdates(defaults: defaults)
    let now = Date()
    for seconds in [0, 100] {
        let delay = await reopened.refresh(paired, at: now.addingTimeInterval(Double(seconds))) { _, decision in
            #expect(decision == nil)
            return .inactive
        }
        #expect(delay == (seconds == 0 ? 5 : 60))
        #expect(reopened.expected == "2.0.0")
    }
    for phase in ["current", "checking", "updated"] {
        _ = await reopened.refresh(paired) { _, _ in .status(try snapshot(phase, "2.0.0")) }
        #expect((reopened.expected == nil) == (phase == "updated"))
    }
}

@MainActor @Test func deferredOfferInSettingsAndVerifiedRollback() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates(defaults: defaults)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.later, status: offer, for: paired) { _, _ in .received }
    #expect(!updates.showsInInbox)
    let quiet = try snapshot("available", deferred: true)
    _ = await updates.refresh(paired) { _, _ in .status(quiet) }
    #expect(!updates.showsInInbox && updates.canChoose)
    await updates.choose(.update, status: quiet, for: paired) { _, _ in .received }
    #expect(updates.expected == "2.0.0")
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("rolledBack", "3.0.0")) }
    #expect(updates.expected != nil)
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("rolledBack")) }
    #expect(updates.expected == nil && updates.status?.offer == nil)
    updates.reset()
    await updates.choose(.update, status: quiet, for: paired) { _, _ in
        Issue.record("old pairing")
        return .received
    }
    #expect(updates.status == nil)
}

@MainActor @Test func staleOfferAndRepliesFromAnOldPairingCannotAct() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates(defaults: defaults)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in .stale }
    #expect(updates.expected == nil && !updates.canChoose)
    _ = await updates.refresh(paired) { _, _ in
        await updates.reset()
        return .status(offer)
    }
    #expect(updates.status == nil)
    let replacement = PairedLife(target: paired.target, generation: 2)
    _ = await updates.refresh(replacement) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in
        Issue.record("tap left its pairing")
        return .received
    }
    #expect(updates.canChoose)
}

@MainActor @Test func hostUpdateDoesNotStrandLaterOrAnUnconfirmedChoice() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates(defaults: defaults)
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("desktop", deferred: true)) }
    #expect(!updates.showsInInbox && !updates.canChoose)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in throw URLError(.timedOut) }
    _ = await updates.refresh(paired, at: Date().addingTimeInterval(601)) { _, decision in
        #expect(decision == nil)
        return .status(offer)
    }
    #expect(updates.canChoose && updates.expected == nil)
    await updates.choose(.update, status: offer, for: paired) { _, _ in .received }
    for first in [true, false] {
        _ = await updates.refresh(paired) { _, _ in .status(try snapshot("updated", "2.0.0")) }
        #expect(updates.showsInInbox == first)
    }
}
