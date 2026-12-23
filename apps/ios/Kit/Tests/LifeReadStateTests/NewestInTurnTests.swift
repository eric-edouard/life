import LifeReadState
import Testing

@MainActor
@Test func quickPicksGoOneAfterTheOtherAndTheNewestLast() async {
    let turns = NewestInTurn()
    var sent: [String] = []
    var letGo: CheckedContinuation<Void, Never>?
    let first = Task {
        await turns.run("level") {
            sent.append("first")
            await withCheckedContinuation { letGo = $0 }
            return "kept first"
        }
    }
    while letGo == nil { await Task.yield() }
    let passed = Task {
        await turns.run("level") {
            sent.append("passed"); return "kept passed"
        }
    }
    await Task.yield()
    let newest = Task {
        await turns.run("level") {
            sent.append("newest"); return "kept newest"
        }
    }
    await Task.yield()
    #expect(await turns.run("another") { "at once" } == "at once", "one setting never waits for another")
    #expect(sent == ["first"])

    letGo?.resume()
    #expect(await first.value == "kept first")
    #expect(await passed.value == nil)
    #expect(await newest.value == "kept newest")
    #expect(sent == ["first", "newest"])
}
