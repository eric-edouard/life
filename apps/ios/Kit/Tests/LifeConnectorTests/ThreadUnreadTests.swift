@testable import LifeCache
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing
import Wire

private let noon = Date(timeIntervalSince1970: 1_766_500_000)

private func said(
    _ minute: Double, words: String = "", answer: String? = nil, answeredAfter: Double = 0,
    phase: ThreadEntry.Phase = .answered
) -> ThreadEntry {
    var entry = ThreadEntry(id: UUID(), at: noon + minute * 60, words: words, key: "", phase: phase)
    entry.answer = answer
    entry.answeredAt = answer == nil ? nil : entry.at + answeredAfter * 60
    return entry
}

private func timeline(_ entries: [ThreadEntry], _ requests: [RequestThreadItem] = []) -> ThreadTimeline {
    ThreadTimeline(entries: entries, lateReplies: { _ in [] }, calendar: .current, requests: requests)
}

@Test func unreadStartsAtTheOldestWordsLifeSaidSinceHeRead() throws {
    let read = said(0, answer: "Good morning.")
    let brief = said(10, answer: "Here is your day.")
    let later = said(20, answer: "The parcel came.")
    let thread = timeline([read, brief, later])
    let unread = try #require(thread.unread(after: read.at))
    #expect(unread.first == brief.id)
    #expect(unread.index == 1)
    #expect(unread.count == 2)
    #expect(thread.lifeLastSpokeAt == later.at)
    #expect(thread.unread(after: later.at) == nil)
}

@Test func anAnswerThatCameAfterHeLeftIsUnreadHoweverOldHisAsk() throws {
    let ask = said(0, words: "Which train?", answer: "The 10:04.", answeredAfter: 15)
    #expect(timeline([ask]).unread(after: noon + 5 * 60)?.first == ask.id)
}

@Test func hisOwnWordsAndWhatHasNoAnswerAreNeverUnread() {
    let entries = [
        said(1, words: "Still going", phase: .sending), said(2, words: "Failed", phase: .failed),
        said(3, words: "Reacted to", answer: ""),
    ]
    #expect(timeline(entries).unread(after: noon) == nil)
    #expect(timeline(entries).lifeLastSpokeAt == nil)
}

@Test func onlyAnOpenRequestStandingOnItsOwnCounts() throws {
    func request(_ ref: String, state: String) throws -> RequestThreadItem {
        try #require(
            ThreadRead.parsed(
                #"{"items":[{"kind":"ask","ref":"\#(ref)","at":"2027-01-01T10:00:00.000Z","state":"\#(state)","isOpen":false}]}"#
            ).cards.first)
    }
    let open = try request("dec_open", state: "needs_you")
    let settled = try request("dec_settled", state: "settled")
    #expect(timeline([], [open, settled]).unread(after: noon)?.count == 1)
    var answer = said(0, answer: "I drafted a reply.")
    answer.refs = ["dec_open"]
    #expect(timeline([answer], [open]).unread(after: noon) == nil)
}

@MainActor @Test func whatHeReadIsKeptOnThePhoneAndGoesWithThePairing() async throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "thread-\(UUID())"))
    let first = LifeThread(api: FakeLife(), cache: cache)
    first.adopt([try wireEntry(4, words: "", answer: "Good morning.")])
    first.hasRead(through: noon)
    first.hasRead(through: noon - 60)
    await first.savesWritten()
    let resumed = LifeThread(api: FakeLife(), cache: cache)
    resumed.restoreIfNeeded()
    #expect(resumed.readThrough == noon)
    resumed.startOver()
    #expect(resumed.readThrough == nil)
}

@MainActor @Test func aWeekAwayIsReadWholeBeforeAnyOfItCountsAsRead() async throws {
    @Sendable func page(_ id: Int, daysAgo: Double, earlier: Double?) -> String {
        let at = (noon - daysAgo * 86_400).formatted(.wire)
        let before = earlier.map { "\"\((noon - $0 * 86_400).formatted(.wire))\"" } ?? "null"
        return """
            {"items":[{"kind":"entry","id":\(id),"at":"\(at)","words":"","answer":"Brief \(id)","answeredAt":"\(at)",\
            "error":null,"follows":null,"handed":[],"reactions":[],"refs":[]}],"earlier":\(before)}
            """
    }
    let life = FakeLife()
    life.conversationPage = { before, _, _ in
        let isSecond = before == (noon - 3 * 86_400).formatted(.wire)
        return try await VersionedReadResponse.decoded(
            isSecond ? page(2, daysAgo: 5, earlier: 7.5) : page(1, daysAgo: 8, earlier: 9), parse: ThreadRead.parsed)
    }
    let thread = LifeThread(api: life)
    thread.hasRead(through: noon - 7 * 86_400)
    let newest = try ThreadRead.parsed(page(3, daysAgo: 1, earlier: 3))
    thread.seedHistoryCursor(from: newest)
    thread.adopt(newest.entries)
    for loaded in [1, 2] {
        #expect(thread.entries.count == loaded)
        #expect(!thread.holdsAllUnread)
        thread.hasRead(through: noon)
        #expect(thread.readThrough == noon - 7 * 86_400)
        await thread.loadEarlier()
    }
    #expect(thread.holdsAllUnread)
    let unread = timeline(thread.entries).unread(after: noon - 7 * 86_400)
    #expect(unread?.count == 2)
    #expect(unread?.since == noon - 5 * 86_400)
    thread.hasRead(through: noon)
    #expect(thread.readThrough == noon)
}

@Test func catchingUpReadsFromThereAndNoLongerHoldsTheBottom() {
    var state = ThreadScrollState()
    state.applyJump(.unread(UUID()))
    #expect(state.mode == .reading)
    #expect(!state.anchorsBottomOnSizeChanges)
}

@Test func tallOwnerBubbleAboveViewportDoesNotMarkVisibleAnswerAsUnreadAbove() {
    // 10-line bubble (260 pt) ends 68 pt below viewport top (y=1000): turn top is at 1000 - 192 = 808 (above screen),
    // while Life's answer starts at 1000 + 68 + 28 = 1096 (visible on screen).
    let top = 1000.0
    let turnTop = top + 68.0 - 260.0
    let answerStart = top + 68.0 + 28.0
    #expect(ThreadUnreadPosition.isAbove(startY: turnTop, top: top, slack: 44))
    #expect(!ThreadUnreadPosition.isAbove(startY: answerStart, top: top, slack: 44))
    #expect(ThreadUnreadPosition.isOnScreen(startY: answerStart, top: top, viewportHeight: 600, slack: 44))
    // Once scrolled down past where Life's answer started, it counts as above the screen.
    #expect(ThreadUnreadPosition.isAbove(startY: answerStart, top: answerStart + 60, slack: 44))
}
