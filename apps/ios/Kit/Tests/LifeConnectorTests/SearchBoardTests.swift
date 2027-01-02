import LifeThreadState
import Foundation
import LifeNavigation
import LifeWire
import Testing

private func hit(_ kind: PhoneSearchHit.Kind, _ id: String, _ title: String, at: String = "", group: String? = nil)
    -> PhoneSearchHit
{
    PhoneSearchHit(
        id: id, kind: kind, title: title, snippet: "", at: at, turnId: kind == .lifeTurn ? 1 : nil,
        conversationId: kind == .transcript ? id : nil, group: group)
}

private func reply(
    _ tier: PhoneSearchReply.Tier, _ hits: [PhoneSearchHit], notices: [String]? = nil, spelled: String? = nil
)
    -> PhoneSearchReply
{ PhoneSearchReply(tier: tier, hits: hits, notices: notices, spelled: spelled) }

private let ana = SearchFind(id: "person:ana", kind: .people, title: "Ana Lease", opens: .person("person:ana"))
private let setting = SearchFind(id: "s", kind: .settings, title: "Lease alerts", opens: .setting("s"))

private func asked(_ words: String = "lease", local: [SearchFind] = []) -> SearchBoard {
    var board = SearchBoard()
    board.ask(words, local: local, isOutOfReach: false)
    return board
}

@Test func searchReadsAnsweringInReverseNeverMoveARowOnScreen() {
    var board = asked(local: [ana, setting])
    #expect(board.sections.map(\.kind) == [.people])
    board.receive(reply(.deep, [hit(.transcript, "conv_1", "Ana")]), for: .deep)
    board.receive(reply(.meaning, [hit(.mail, "m1", "Lease")]), for: .meaning)
    let before = board.sections.flatMap(\.rows)
    board.receive(reply(.memory, [hit(.mail, "m2", "Lease two"), hit(.note, "n1", "Lease note")]), for: .memory)
    #expect(!board.isSettled)
    board.receive(reply(.fast, [hit(.matter, "matter_1", "The lease")]), for: .fast)
    #expect(Array(board.sections.flatMap(\.rows).prefix(before.count)) == before)
    #expect(board.sections.map(\.kind) == [.people, .saidAloud, .mail, .notes, .matters, .settings])
    #expect(board.isWhole)
}

@Test func searchKindsFoundTogetherStandInTheirOrder() {
    var board = asked(local: [setting, ana])
    board.receive(
        reply(.fast, [hit(.screen, "s1", "Arc"), hit(.project, "project:p", "Lease"), hit(.matter, "m", "Lease")]),
        for: .fast)
    #expect(board.sections.map(\.kind) == [.people, .matters, .projects, .settings, .screen])
}

@Test func searchAKindWithAnotherUnderItKeepsItsRowsAndOnlyCountsMore() {
    var board = asked()
    board.receive(reply(.memory, [hit(.mail, "m1", "Lease"), hit(.note, "n1", "Lease")]), for: .memory)
    board.receive(reply(.meaning, [hit(.mail, "m2", "Rent"), hit(.note, "n2", "Rent")]), for: .meaning)
    #expect(board.sections[0].rows.map(\.id) == ["m1"])
    #expect(board.sections[0].hasMore && board.sections[0].finds.count == 2)
    #expect(board.sections[1].rows.map(\.id) == ["n1", "n2"])
}

@Test func searchShowsOneThreadOneTurnAndOneLookOnce() {
    let local = SearchFind(
        id: SearchFind.turnID(1), kind: .askedLife, title: "Lease?", opens: .turn(entry: 1, local: UUID()))
    var board = asked(local: [local])
    board.receive(
        reply(
            .fast,
            [hit(.lifeTurn, "thread:1", "Lease?"), hit(.screen, "s1", "Arc · Lease", at: "2026-12-10T10:00:00Z")]
        ), for: .fast)
    board.receive(reply(.memory, [hit(.mail, "m1", "Lease", group: "t")]), for: .memory)
    board.receive(reply(.meaning, [hit(.mail, "m2", "Re: Lease", group: "t")]), for: .meaning)
    board.receive(
        reply(
            .deep,
            [
                hit(.screen, "s2", "Arc · Lease", at: "2026-12-10T10:05:00Z"),
                hit(.screen, "s3", "Arc · Lease", at: "2026-12-10T12:05:00Z"),
            ]), for: .deep)
    #expect(board.finds.map(\.id) == ["turn 1", "s1", "s3", "t"])
}

@Test func searchTypingKeepsWhatStillMatchesAndPutsKindsBackInOrder() {
    var board = asked("lea")
    board.receive(reply(.memory, [hit(.mail, "m1", "The lease"), hit(.mail, "m2", "Leather")]), for: .memory)
    board.receive(reply(.fast, [hit(.matter, "matter_1", "Lease")]), for: .fast)
    #expect(board.sections.map(\.kind) == [.mail, .matters])
    board.ask("lease", local: [], isOutOfReach: false)
    #expect(board.finds.map(\.id) == ["matter_1", "m1"])
    #expect(board.pending == SearchBoard.tiers)
    board.ask(" ", local: [], isOutOfReach: false)
    #expect(board.sections.isEmpty && board.isSettled)
}

@Test func searchSaysNothingFoundOnlyOnceEverythingWasLookedIn() {
    var board = asked()
    for tier in [PhoneSearchReply.Tier.fast, .memory, .meaning] { board.receive(reply(tier, []), for: tier) }
    #expect(!board.isSettled)
    board.fail(.deep)
    #expect(board.isSettled && !board.isWhole && !board.isPhoneOnly)
    // Late, it still counts.
    board.receive(reply(.deep, []), for: .deep)
    #expect(board.isWhole)

    var away = SearchBoard()
    away.ask("lease", local: [ana, setting], isOutOfReach: true)
    #expect(away.isPhoneOnly && away.finds.count == 2)

    var partly = asked()
    partly.receive(reply(.memory, [], notices: ["Mail can't be read."]), for: .memory)
    #expect(partly.notices.count == 1)
}

@Test func searchWaitsForEveryoneInHisLifeAndSaysWhenTheyCouldNotBeRead() {
    var board = SearchBoard()
    board.ask("lease", local: [], isOutOfReach: false, directory: .awaited)
    for tier in SearchBoard.tiers { board.receive(reply(tier, []), for: tier) }
    #expect(!board.isSettled && !board.isWhole)
    var read = board
    read.receiveDirectory([ana])
    #expect(read.isWhole && read.finds == [ana])
    board.missDirectory()
    #expect(board.isSettled && !board.isWhole)
}

@Test func searchKeepsOnlyThisPhonesOwnWhenTheComputerAnswersNothing() {
    var board = asked("lea", local: [ana])
    board.receive(reply(.memory, [hit(.mail, "m1", "Lease")]), for: .memory)
    board.ask("lease", local: [ana], isOutOfReach: false)
    #expect(board.finds.count == 2)
    for tier in SearchBoard.tiers { board.fail(tier) }
    #expect(board.isPhoneOnly && board.finds == [ana])
}

@Test func searchInksTheWordsHeMeantAndNeverBlinksWhileHeTypesOn() {
    var board = asked("leese")
    #expect(board.ink == ["leese"])
    board.receive(
        reply(.fast, [hit(.matter, "m", "The lease"), hit(.matter, "n", "Lease papers")], spelled: "lease"), for: .fast)
    #expect(board.ink == ["leese", "lease"])
    // One letter more: the rows stay up until Life says what the new words are.
    board.ask("leese p", local: [], isOutOfReach: false)
    #expect(board.finds.map(\.id) == ["m", "n"])
    board.receive(reply(.memory, [], spelled: "lease p"), for: .memory)
    #expect(board.finds.map(\.id) == ["n"])
    // Other words: nothing of the old ones.
    board.ask("dinner", local: [], isOutOfReach: false)
    #expect(board.finds.isEmpty && board.ink == ["dinner"])
}

@MainActor @Test func searchLooksThroughThisPhoneForTheWordsHeMeant() async throws {
    var waits = SearchStore.Waits()
    waits.letter = .zero
    let store = SearchStore(waits: waits)
    let lea = SearchFind(id: "s2", kind: .settings, title: "Leese", opens: .setting("s2"))
    let held: SearchStore.Held = { $0 == "lease" ? [ana, setting] : [lea] }
    store.search("leese", held: held, isOutOfReach: false) { _, tier in reply(tier, [], spelled: "lease") }
    while store.board.words != "leese" || !store.board.isSettled { try await Task.sleep(for: .milliseconds(5)) }
    // A setting is spelled as he typed it, so only people are looked for as he meant.
    #expect(Set(store.board.finds.map(\.id)) == ["s2", "person:ana"])
}

@MainActor @Test func searchNeverPutsWhatHeMeantBeforeATurnThatSaysWhatHeTyped() async throws {
    var waits = SearchStore.Waits()
    waits.letter = .zero
    for isTyped in [true, false] {
        let store = SearchStore(waits: waits)
        let old = SearchFind(id: "old", kind: .askedLife, title: "The lease", opens: .turn(entry: 9, local: nil))
        let held: SearchStore.Held = { $0 == "lease" ? [old] : [] }
        var fast: CheckedContinuation<PhoneSearchReply, any Error>?
        store.search("leese", held: held, isOutOfReach: false) { _, tier in
            guard tier == .fast else { return reply(tier, [], spelled: "lease") }
            return try await withCheckedThrowingContinuation { fast = $0 }
        }
        try await until { fast != nil && store.board.pending == [.fast] }
        // The computer may still hold a turn just as he typed it.
        #expect(store.board.finds.isEmpty)
        fast?.resume(
            returning: reply(.fast, isTyped ? [hit(.lifeTurn, "t", "Call Mr Leese")] : [], spelled: "lease"))
        try await until { store.board.isSettled }
        #expect(store.board.finds.map(\.title) == [isTyped ? "Call Mr Leese" : "The lease"])
    }
}

@Test func searchDropsARowUpFromTheLastLetterOnceItsKindHasOneAsHeTyped() {
    func turn(_ id: Int, _ title: String) -> PhoneSearchReply {
        let hit = PhoneSearchHit(id: "thread:\(id)", kind: .lifeTurn, title: title, snippet: "", at: "", turnId: id)
        return reply(.fast, [hit], spelled: "apartment")
    }
    for isLate in [false, true] {
        var board = asked("apartmantx")
        board.receive(turn(1, "The apartment"), for: .fast)
        board.ask("apartmant", local: [], isOutOfReach: false)
        if isLate { board.fail(.fast) }
        board.receive(reply(.memory, [], spelled: "apartment"), for: .memory)
        #expect(board.finds.map(\.title) == ["The apartment"])
        board.receive(turn(2, "Apartmant, spelled so"), for: .fast)
        #expect(board.finds.map(\.title) == ["Apartmant, spelled so"])
    }
}

@Test func searchReadsAnUnknownKindAsNothing() {
    #expect(SearchFind(hit(.unknown, "x", "X"), tokens: []) == nil)
    #expect(SearchFind(hit(.project, "project:flat", "Flat"), tokens: [])?.opens == .project("flat"))
}

@MainActor @Test func searchAnswersToEarlierWordsAndReadsThatNeverEndChangeNothing() async throws {
    var waits = SearchStore.Waits()
    (waits.letter, waits.first, waits.answer) = (.zero, .milliseconds(5), .milliseconds(40))
    let store = SearchStore(waits: waits)
    var open: [(words: String, tier: PhoneSearchReply.Tier, answer: CheckedContinuation<PhoneSearchReply, any Error>)] =
        []
    let read: SearchStore.Read = { words, tier in
        try await withCheckedThrowingContinuation { open.append((words, tier, $0)) }
    }
    // A, then B, then A again: the first A's answers are not the second's.
    store.search("a", local: [setting], isOutOfReach: false, read: read)
    try await until { open.count == 4 }
    store.search("b", local: [], isOutOfReach: false, read: read)
    try await until { open.count == 8 }
    store.search("a", local: [], isOutOfReach: false, read: read)
    try await until { open.count == 12 }
    for call in open[..<8] { call.answer.resume(returning: reply(call.tier, [hit(.matter, "old", "Old a")])) }
    try await until { store.board.isSettled }
    #expect(store.board.finds.isEmpty && store.board.isPhoneOnly)
    // One answers after all.
    let last = open[8...].first { $0.tier == .fast }
    last?.answer.resume(returning: reply(.fast, [hit(.matter, "new", "New a")]))
    try await until { !store.board.finds.isEmpty }
    #expect(store.board.finds.map(\.id) == ["new"] && !store.board.isPhoneOnly)
    for call in open[8...] where call.tier != .fast { call.answer.resume(throwing: CancellationError()) }
}

/// What this phone holds is looked through away from the main thread: what is up stays meanwhile, and only his newest
/// words are ever asked.
@MainActor @Test func searchKeepsWhatIsUpWhileItLooksAndDropsWordsHeTypedPast() async throws {
    let store = SearchStore()
    let read: SearchStore.Read = { _, tier in reply(tier, []) }
    store.search("lease", held: { _ in [ana] }, isOutOfReach: true, read: read)
    try await until { store.board.finds == [ana] }
    let (gate, open) = AsyncStream.makeStream(of: Void.self)
    let slow: SearchStore.Held = { _ in
        for await _ in gate { break }
        return [setting]
    }
    store.search("lease a", held: slow, isOutOfReach: true, read: read)
    #expect(store.board.words == "lease" && store.board.finds == [ana])
    store.search("lease al", held: { _ in [setting] }, isOutOfReach: true, read: read)
    try await until { store.board.words == "lease al" }
    open.finish()
    try await Task.sleep(for: .milliseconds(20))
    #expect(store.board.words == "lease al" && store.board.finds == [setting])
    // He hid something while it looked: nothing it finds comes back.
    store.query = "lease"
    store.search("lease", held: { _ in [ana] }, isOutOfReach: true, read: read)
    // Everyone read for what he looked at before joins nothing after it, whatever he types next.
    let hugo = SearchFind(
        id: "person:hugo", kind: .people, title: "Hugo", detail: "", opens: .person("person:hugo"),
        personRef: "person:hugo")
    let (unread, answer) = AsyncStream.makeStream(of: Void.self)
    store.directoryRead { _ in [hugo] }
    store.readDirectory {
        for await _ in unread { break }
        return false
    }
    store.startOver()
    #expect(store.query.isEmpty)
    store.search("ana", local: [ana], isOutOfReach: false, directory: .awaited, read: read)
    let before = store.board
    answer.finish()
    try await Task.sleep(for: .milliseconds(20))
    #expect(store.board == before)
    store.startOver()
    try await Task.sleep(for: .milliseconds(20))
    #expect(store.board == SearchBoard())
    // No words: at once.
    store.search("lease", held: { _ in [ana] }, isOutOfReach: true, read: read)
    try await until { !store.board.finds.isEmpty }
    store.search("", held: { _ in [ana] }, isOutOfReach: true, read: read)
    #expect(store.board.words.isEmpty && store.board.finds.isEmpty)
}

@Test func searchRemembersNamesAndWordsNeverAMail() throws {
    var recents = SearchRecents()
    recents.note(ana, words: "an")
    recents.note(SearchFind(id: "m", kind: .mail, title: "Private", opens: .evidence("msg:mail|1")), words: "ana")
    recents.note(ana, words: " ana le ")
    #expect(recents.opened.map(\.title) == ["Ana Lease"])
    #expect(recents.searched == ["ana le"])
    let kept = try JSONDecoder().decode(SearchRecents.self, from: JSONEncoder().encode(recents))
    #expect(kept == recents)
}
