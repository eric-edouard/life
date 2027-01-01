import Foundation
import Glance
import LifeThreadState
import LifeTransport
import LifeWire
import Synchronization
import Testing

// What the Live Activity says for each state, and what the phone does outside Life for an ask typed in the app.
// Made-up asks, agents and answers.

private let t0 = Date(timeIntervalSinceReferenceDate: 819_692_805)
private let id = UUID()
private let bike = LifeActivityState.Agent(
    provider: "claudeAgent", doing: "Comparing three quotes", title: "Bike repair", done: 2, total: 5)
private let trip = LifeActivityState.Agent(provider: "codex", title: "Trip to Lisbon")

private func asked(
    _ phase: AskedState.Phase, needs: LifeActivityState.Need? = nil, agents: [LifeActivityState.Agent] = [],
    agentsLead: Bool = false, at: Date? = t0
) -> LifeActivityState {
    LifeActivityState(
        id: id, at: at, needs: needs, lead: .asked(state: .init(asked: "What is on tomorrow", phase: phase)),
        agents: agents, agentsLead: agentsLead)
}

private func voice(_ phase: SpokenAskState.Phase) -> LifeActivityState {
    var ask = SpokenAskState(wakes: [.init(start: t0, end: t0)], phase: phase, joinsUntil: t0)
    ask.asked = "What is on tomorrow"
    return LifeActivityState(id: ask.id, at: t0, lead: .heyLife(state: ask))
}

private let step = AskedState.Phase.answering(entry: 4, step: "Checking your calendar")

@Test func aStepLeadsWithHisQuestionUnderItWhicheverWayHeAsked() {
    for state in [asked(step), voice(.answering(entry: 4, step: "Checking your calendar"))] {
        let shown = LifeActivityPresentation(state)
        #expect(shown.title == "Checking your calendar")
        #expect(shown.detail == "“What is on tomorrow”")
        #expect(shown.isWorking)
        #expect(shown.word == "Answering")
        #expect(shown.agentsLine == nil)
        #expect(shown.link == URL(string: "life://open?screen=entry/4"))
    }
    #expect(LifeActivityPresentation(asked(.answering(entry: 4, step: nil))).title == "Life is answering")
}

@Test func agentsStandBesideAStepAndLeadOnceTheirWorkIsTheNews() {
    let beside = LifeActivityPresentation(asked(step, agents: [bike, trip]))
    #expect(beside.title == "Checking your calendar")
    #expect(beside.agentsLine == "2 agents working")
    #expect(LifeActivityPresentation(asked(step, agents: [bike])).agentsLine == "Comparing three quotes")

    let answered = AskedState.Phase.answered(entry: 4, firstLine: "On it.")
    let one = LifeActivityPresentation(asked(answered, agents: [bike], agentsLead: true))
    #expect(
        (one.mark, one.title, one.detail, one.word) == (
            .agents, "Comparing three quotes", "Bike repair · Step 3 of 5", "3 of 5"
        ))
    #expect(one.agentsLine == nil)
    // Without steps or words of its own, its title is enough and is said once.
    let plain = LifeActivityPresentation(asked(answered, agents: [trip], agentsLead: true))
    #expect((plain.title, plain.detail, plain.word) == ("Trip to Lisbon", nil, "Working"))

    var many = asked(answered, agents: [bike, trip, trip], agentsLead: true)
    many.agentCount = 5
    let several = LifeActivityPresentation(many)
    #expect((several.title, several.detail, several.word) == ("5 agents working", nil, "5"))
    #expect(several.agents.count == 3)
}

@Test func faceIDComesBeforeEverythingUntilHisComputerGoesQuiet() {
    let state = asked(step, needs: .face, agents: [bike])
    let shown = LifeActivityPresentation(state)
    #expect((shown.title, shown.word) == ("Confirm in Life", "Needs you"))
    #expect(shown.agentsLine == nil)
    #expect(LifeActivityPresentation(state, isStale: true).title == "No news from your computer")
}

@Test func aQuietComputerSaysWhenItWasLastHeardAndWhatItWasDoing() {
    let hour = t0.formatted(date: .omitted, time: .shortened)
    for state in [asked(step), voice(.answering(entry: 4, step: "Checking your calendar"))] {
        let shown = LifeActivityPresentation(state, isStale: true)
        #expect(shown.title == "No news from your computer")
        #expect(shown.detail == "Last heard \(hour), checking your calendar")
        #expect(shown.word == "No news")
        #expect(!shown.isWorking)
    }
    // An answer is still an answer, without agents nobody vouches for; agents alone aren't.
    let answered = AskedState.Phase.answered(entry: 4, firstLine: "Thursday at 10.")
    let kept = LifeActivityPresentation(asked(answered, agents: [bike]), isStale: true)
    #expect((kept.answer, kept.agentsLine) == ("Thursday at 10.", nil))
    #expect(
        LifeActivityPresentation(asked(answered, agents: [bike], agentsLead: true), isStale: true).detail
            == "Last heard \(hour)")
}

@Test func aReasonSplitsIntoWhatHappenedAndWhatFollows() {
    let shown = LifeActivityPresentation(
        asked(.entryEnded(entry: 4, line: "Claude’s limit is reached. Resets today at 17:00.", canContinue: false)))
    #expect(
        (shown.title, shown.detail, shown.word) == ("Claude’s limit is reached", "Resets today at 17:00.", "Stopped"))
    #expect(
        LifeActivityPresentation(voice(.entryEnded(entry: 4, line: "Stopped.", canContinue: true))).title == "Stopped")
}

@Test func whatWaitsSaysWhoIsAwayAndHowManyWait() {
    let one = LifeActivityPresentation(asked(.waiting(count: 1, reach: .computerNotAnswering), at: nil))
    #expect((one.title, one.detail) == ("Your computer isn’t answering", "1 request waits. It goes when it’s back."))
    let two = LifeActivityPresentation(asked(.waiting(count: 2, reach: .offline), at: nil))
    #expect((two.title, two.detail) == ("You’re offline", "2 requests wait. They go when you’re back."))
    let unknown = LifeActivityPresentation(asked(.waiting(count: 1, reach: .unknownPhone), at: nil))
    #expect((unknown.title, unknown.detail) == ("Your computer doesn’t know this phone", "Open Life."))
    // Asleep, only he can send them.
    #expect(
        LifeActivityPresentation(asked(.waiting(count: 1, reach: .computerNotAnswering)), isStale: true).title
            == "Open Life to send it")
    #expect(LifeActivityPresentation(asked(.sending), isStale: true).title == "Open Life to send it")
}

@Test func aSendSaysHowItEnded() {
    func shown(_ state: SendState, isStale: Bool = false) -> LifeActivityPresentation {
        LifeActivityPresentation(LifeActivityState(id: id, lead: .send(state: state)), isStale: isStale)
    }
    #expect((shown(.sending).title, shown(.sending).word) == ("Sending your message", "Sending"))
    #expect(shown(.sending, isStale: true).title == "Open Life to check it")
    #expect(shown(.sent).title == "Sent")
    let failed = shown(.failed(line: "WhatsApp didn’t take it. Try again."))
    #expect((failed.title, failed.detail, failed.word) == ("WhatsApp didn’t take it", "Try again.", "Not sent"))
}

@Test func aDictationWithTheAppAwayRunsItsTimeThenSaysItStopped() {
    func shown(_ state: DictatingState, isStale: Bool = false) -> LifeActivityPresentation {
        LifeActivityPresentation(LifeActivityState(id: id, lead: .dictating(state: state)), isStale: isStale)
    }
    let recording = shown(.recording(since: t0))
    #expect((recording.title, recording.recordingSince) == ("Dictating to Life", t0))
    // An app that died can't say so: nothing heard from it for two minutes reads as stopped, its time gone.
    for ended in [shown(.stopped), shown(.recording(since: t0), isStale: true)] {
        #expect((ended.title, ended.detail) == ("Recording stopped", "Open Life for your words"))
        #expect(ended.recordingSince == nil)
    }
    let state = LifeActivityState(id: id, lead: .dictating(state: .recording(since: t0)))
    #expect(state.staleAt(now: t0) == t0.addingTimeInterval(LifeActivityState.phoneStaleAfter))
    #expect(DictatingState.renewsEvery < LifeActivityState.phoneStaleAfter)
}

@Test func onlyAStateThatMayStillChangeGoesStale() {
    #expect(asked(.sending, at: nil).staleAt(now: t0) == t0.addingTimeInterval(LifeActivityState.phoneStaleAfter))
    // From when his computer last spoke, not from when the phone redraws it.
    let later = t0.addingTimeInterval(300)
    #expect(asked(step).staleAt(now: later) == t0.addingTimeInterval(LifeActivityState.heardStaleAfter))
    let answered = AskedState.Phase.answered(entry: 4, firstLine: nil)
    #expect(asked(answered).staleAt(now: t0) == nil)
    #expect(
        asked(answered, agents: [bike]).staleAt(now: later) == t0.addingTimeInterval(LifeActivityState.heardStaleAfter))
}

// MARK: An ask typed in the app

private func ask(_ standing: AskedAsk.Standing, _ id: UUID = id) -> AskedAsk {
    AskedAsk(id: id, words: "What is on tomorrow", standing: standing)
}
private func state(_ phase: AskedState.Phase) -> AskedState { AskedState(asked: "What is on tomorrow", phase: phase) }

@Test func aTypedAskShowsFromItsSendingAndItsComputerTakesOver() {
    var outside = AskedOutside()
    #expect(outside.follow(ask(.sending), isInFront: true) == [.start(id, state(.sending))])
    #expect(
        outside.follow(ask(.waiting(count: 1, reach: .offline)), isInFront: true)
            == [.update(id, state(.waiting(count: 1, reach: .offline)))])
    #expect(
        outside.follow(ask(.taken(entry: 4)), isInFront: true) == [.update(id, state(.answering(entry: 4, step: nil)))])
    outside.heardFromComputer(id)
    // From here the phone changes none of its words.
    #expect(outside.follow(ask(.taken(entry: 4)), isInFront: false) == [])
    #expect(outside.follow(ask(.settled(isWorkRunning: false)), isInFront: false) == [])
}

@Test func anAnswerReadInLifeNeedsNoLockScreenUnlessItsWorkGoesOn() {
    for (isInFront, isWorkRunning, commands) in [
        (true, false, [AskedOutside.Command.end(id, nil, stays: nil)]), (true, true, []), (false, false, []),
    ] {
        var outside = AskedOutside()
        _ = outside.follow(ask(.sending), isInFront: true)
        outside.heardFromComputer(id)
        #expect(outside.follow(ask(.settled(isWorkRunning: isWorkRunning)), isInFront: isInFront) == commands)
    }
}

@Test func anAskThatNeverReachedLifeSaysWhyOnceHeIsAway() {
    var outside = AskedOutside()
    _ = outside.follow(ask(.sending), isInFront: true)
    #expect(
        outside.follow(ask(.notSent(line: "Too long.")), isInFront: false)
            == [
                .end(
                    id, state(.entryEnded(entry: nil, line: "Too long.", canContinue: false)),
                    stays: HeyLifeActivityStep.endStays)
            ])
}

@Test func anActivityPutAwayOrReplacedNeverComesBackForThatAsk() {
    var outside = AskedOutside()
    _ = outside.follow(ask(.sending), isInFront: true)
    outside.gone(id)
    #expect(outside.follow(ask(.waiting(count: 1, reach: .computerNotAnswering)), isInFront: true) == [])
    let next = UUID()
    #expect(outside.follow(ask(.sending, next), isInFront: true) == [.start(next, state(.sending))])
    #expect(outside.follow(nil, isInFront: true) == [.end(next, nil, stays: nil)])
}

@Test func anAskFromElsewhereStartsNone() {
    var outside = AskedOutside()
    #expect(outside.follow(ask(.sending), isInFront: false) == [])
    #expect(outside.follow(ask(.waiting(count: 1, reach: .offline)), isInFront: true) == [])
    #expect(outside.follow(ask(.settled(isWorkRunning: false), UUID()), isInFront: true) == [])
}

// MARK: "Hey Life", held by its agents

@Test func anAnswerWhoseWorkGoesOnIsEndedByHisComputerNeverByThePhone() {
    var outside = HeyLifeOutside()
    var asking = SpokenAskState(
        wakes: [.init(start: t0, end: t0)], phase: .answering(entry: 4, step: nil), joinsUntil: t0)
    _ = outside.follow(asking, now: t0)
    _ = outside.started(now: t0)
    asking.phase = .answered(entry: 4, firstLine: "On it.")
    #expect(
        outside.follow(asking, sight: .init(isWorkRunning: true), now: t0.addingTimeInterval(30)) == [.update(asking)])
    #expect(outside.expire(sight: .init(isWorkRunning: true), now: t0.addingTimeInterval(9000)) == [])

    // Known to be running only once its timer was set: the timer asks again.
    var late = HeyLifeOutside()
    asking.joinsUntil = t0.addingTimeInterval(60)
    _ = late.follow(asking, now: t0)
    _ = late.started(now: t0)
    #expect(late.expire(sight: .init(isWorkRunning: true), now: t0.addingTimeInterval(61)) == [])
    #expect(late.expire(now: t0.addingTimeInterval(9000)) == [])
}

/// The activity of a wake his computer has pushed "On it." for, and that state.
private func held() -> (outside: HeyLifeOutside, asking: SpokenAskState, pushed: SpokenAskState) {
    let asking = SpokenAskState(wakes: [.init(start: t0, end: t0)], phase: .transcribing, joinsUntil: t0)
    var outside = HeyLifeOutside()
    _ = outside.follow(asking, now: t0)
    _ = outside.started(now: t0)
    var pushed = asking
    pushed.phase = .answered(entry: 4, firstLine: "On it.")
    _ = outside.pushed(pushed, now: t0)
    return (outside, asking, pushed)
}
private let away = HeyLifeOutside.Sight(isWorkRunning: nil, isInFront: false)

@Test func awayFromLifeAnAnswerHisComputerPushedIsHisComputersToEnd() {
    let start = held()
    var (outside, asking) = (start.outside, start.asking)
    let pushed = start.pushed
    // As the thread says it of any ask with an entry; a pushed state never does.
    asking.acceptsContinuation = false
    asking.phase = .answered(entry: 4, firstLine: "On it.")
    let later = t0.addingTimeInterval(30)
    #expect(outside.follow(asking, sight: away, now: later) == [.update(pushed)])
    #expect(outside.expire(sight: away, now: t0.addingTimeInterval(9000)) == [])
    // In front, with a read that shows no work left, the phone ends it.
    #expect(outside.follow(asking, now: later).isEnd)

    // His computer never spoke of it: the phone's end is the only one.
    var unheard = HeyLifeOutside()
    _ = unheard.follow(asking, sight: away, now: t0)
    _ = unheard.started(now: t0)
    asking.phase = .ended(.noNews)
    #expect(unheard.follow(asking, sight: away, now: later).isEnd)
}

@Test(arguments: [HeyLifeEnd.noNews, .pendantDropped]) func whatThePhoneAloneCallsOverNeverStandsOverAnAnswer(
    _ end: HeyLifeEnd
) {
    for sight in [away, .init()] {
        // The ask itself, its entry never read here.
        var (outside, asking, pushed) = held()
        asking.phase = .ended(end)
        #expect(!outside.follow(asking, sight: sight, now: t0.addingTimeInterval(200)).isEnd)

        // Speech after it that comes to nothing: the answer shows again, and his computer still moves it on.
        (outside, asking, pushed) = held()
        asking.isContinuation = true
        asking.words = "and call the garage"
        #expect(outside.follow(asking, sight: sight, now: t0.addingTimeInterval(5)).first == .update(asking))
        asking.phase = .ended(end)
        #expect(outside.follow(asking, sight: sight, now: t0.addingTimeInterval(200)) == [.update(pushed)])
        pushed.phase = .answered(entry: 5, firstLine: "Called.")
        #expect(outside.pushed(pushed, now: t0.addingTimeInterval(210)) == [])
        #expect(!outside.expire(sight: sight, now: t0.addingTimeInterval(9000)).isEnd)
    }
}

/// A noise in his pocket, dropped once its window closes: the ask is its answer again.
@Test func aNoiseAfterAnAnswerLeavesTheAnswerShowing() {
    let start = held()
    var (outside, asking) = (start.outside, start.asking)
    let pushed = start.pushed
    asking.isContinuation = true
    asking.phase = .listening
    _ = outside.follow(asking, sight: away, now: t0.addingTimeInterval(5))
    asking.isContinuation = nil
    asking.phase = .answered(entry: 4, firstLine: "On it.")
    #expect(outside.follow(asking, sight: away, now: t0.addingTimeInterval(20)) == [.update(pushed)])
    #expect(outside.pushed(pushed, now: t0.addingTimeInterval(300)) == [])
    #expect(outside.activityEnded(id: asking.id, now: t0.addingTimeInterval(400)) == [])
}

@Test func awayTheNewerOfThePhonesWordAndHisComputersStands() {
    let later = t0.addingTimeInterval(20)
    // The phone last read it answering; his computer has answered since.
    var (outside, asking, pushed) = held()
    asking.phase = .answering(entry: 4, step: nil)
    #expect(outside.follow(asking, sight: away, now: later) == [.update(pushed)])

    // The phone streamed the answer; his computer's last word is still the step before it.
    outside = HeyLifeOutside()
    asking.phase = .transcribing
    _ = outside.follow(asking, now: t0)
    _ = outside.started(now: t0)
    pushed.phase = .answering(entry: 4, step: nil)
    _ = outside.pushed(pushed, now: t0)
    asking.phase = .answered(entry: 4, firstLine: "On it.")
    #expect(outside.follow(asking, sight: away, now: later) == [.update(asking)])

    // Both are on the same entry, his computer a step further, and only the join window closes.
    outside = HeyLifeOutside()
    (asking.phase, asking.acceptsContinuation) = (.answering(entry: 4, step: nil), true)
    _ = outside.follow(asking, now: t0)
    _ = outside.started(now: t0)
    pushed.phase = .answering(entry: 4, step: "Checking your calendar")
    _ = outside.pushed(pushed, now: t0)
    asking.acceptsContinuation = false
    #expect(outside.follow(asking, sight: away, now: later) == [])

    // Follow-up words sent, his computer already on them, and only the join window closes.
    (outside, asking, pushed) = held()
    (asking.isContinuation, asking.sent, asking.acceptsContinuation) = (true, "and call the garage", true)
    _ = outside.follow(asking, sight: away, now: t0.addingTimeInterval(5))
    asking.acceptsContinuation = false
    #expect(outside.follow(asking, sight: away, now: later) == [])
}

@Test func speechPushedAsItsOwnEntryWhileHeIsAwayShowsThatEntry() {
    var (outside, asking, pushed) = held()
    asking.isContinuation = true
    _ = outside.follow(asking, sight: away, now: t0.addingTimeInterval(5))
    pushed.phase = .answering(entry: 5, step: "Calling the garage")
    // Still being heard here: the phone's words stay until they end.
    #expect(outside.pushed(pushed, now: t0.addingTimeInterval(20)) == [.update(asking)])
    asking.phase = .ended(.noNews)
    #expect(outside.follow(asking, sight: away, now: t0.addingTimeInterval(200)) == [.update(pushed)])
}

extension [HeyLifeOutside.Command] {
    fileprivate var isEnd: Bool { contains { if case .end = $0 { true } else { false } } }
}

// MARK: The thread's word on it

@MainActor @Test func theThreadTellsEachStandingOfTheNewestTypedAskOnce() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life, now: { t0 })
    var told: [AskedAsk?] = []
    thread.onAskedChange = { told.append($0) }
    thread.reach = .offline
    let row = try #require(thread.ask("What is on tomorrow", screen: MainSessionScreen()))
    try await until { thread.entries.first { $0.id == row }?.phase == .waiting }
    let id = try #require(told.first??.id)
    // Offline from the start: it never claims to be sending.
    #expect(told.map(\.?.standing) == [.waiting(count: 1, reach: .offline)])

    thread.reach = .computerNotAnswering
    #expect(told.last??.standing == .waiting(count: 1, reach: .computerNotAnswering))

    var record = try wireEntry(9, words: "What is on tomorrow", at: t0)
    record.askKey = life.askedKeys.withLock { $0.last ?? nil }
    #expect(record.askKey.flatMap(UUID.init(uuidString:)) == id)
    thread.adopt([record])
    #expect(told.last??.standing == .taken(entry: 9))
    record = try wireEntry(9, words: "What is on tomorrow", answer: "Lunch with Sam.", at: t0)
    record.askKey = life.askedKeys.withLock { $0.last ?? nil }
    thread.adopt([record])
    #expect(told.last??.standing == .settled(isWorkRunning: false))
    // Handed to an agent that hasn't begun: still to be done.
    record = try wireEntry(
        9, words: "What is on tomorrow", answer: "On it.", at: t0, handed: [["kind": "booking", "running": false]])
    record.askKey = life.askedKeys.withLock { $0.last ?? nil }
    thread.adopt([record])
    #expect(told.last??.standing == .settled(isWorkRunning: true))
    #expect(thread.isWorkRunning(on: 9) == true && thread.isWorkRunning(on: 10) == nil)
    let count = told.count
    thread.adopt([record])
    #expect(told.count == count)

    // A wake's own words are "Hey Life"'s to show.
    thread.ask("Spoken", screen: MainSessionScreen(), wakeStart: t0)
    #expect(told.count == count)
    thread.startOver()
    #expect(told.last == .some(nil))
}
