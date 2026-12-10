@testable import LifeMessaging
@testable import LifeReadState
@testable import LifeWire
import Foundation
import Testing

/// A newer read of a slot cancels the one it supersedes, which applies nothing and says nothing of reach.
@MainActor @Test func aNewerReadCancelsTheReadItSupersedes() async throws {
    let reads = LatestRead(generation: PairingGeneration(), now: { .now })
    var noted: [Result<Void, MCPError>] = []
    reads.noteRead = { result, _ in noted.append(result) }
    let first = Task {
        await reads.answer("list") {
            try await Task.sleep(for: .seconds(60))
            return "old"
        }
    }
    await Task.yield()
    let second = await reads.answer("list") { "new" }
    #expect(await first.value == nil)
    #expect(try second?.0.get() == "new")
    #expect(noted.count == 1)
}
