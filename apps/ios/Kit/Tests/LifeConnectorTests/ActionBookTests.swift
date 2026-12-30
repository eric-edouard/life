@testable import LifeActions
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing

/// An answer running when the phone is paired again: the new Life's card under the same ref starts at rest, and the
/// old tap's late failure never lands on it.
@Test func aLateEndOfAnActionFromAnEarlierPairingNeverLandsOnTheNewOne() {
    var book = ActionBook<String>()
    let key = "name:alex"
    let (began, again) = (book.begin(key), book.begin(key))
    #expect(began && !again)
    let begun = book.pairing
    book.startOver(pairing: 1)
    #expect(book[key] == nil)
    let fresh = book.begin(key)
    let late = book.apply(.failed(ActionFailure(.unreachable)), to: key, begunIn: begun)
    #expect(fresh && !late)
    #expect(book[key]?.isRunning == true)
    let own = book.apply(.succeeded(.recorded), to: key, begunIn: book.pairing)
    #expect(own && book[key] == .succeeded(.recorded, steps: []))
    book.forget(key)
    #expect(book[key] == nil)
}

/// An answer the Mac says nothing about: "Still working…" after 8 s, then not done after 20 s, its same tap allowed again;
/// a word from Life (its plan, a step) starts the silence over, the phone's own retry step does not.
@Test func anActionTheMacSaysNothingAboutEndsNotDoneAfterTwentySeconds() {
    // An answer with no plan ends after 20 s; once a plan arrived, silence alone does not end it before its limit.
    var book = ActionBook<String>()
    let (key, start) = ("answer:obs_1", Date(timeIntervalSince1970: 0))
    _ = book.begin(key, at: start)
    _ = book.apply(.planned([], limitSeconds: nil, at: start), to: key, begunIn: 0, at: start.addingTimeInterval(1))
    #expect(book.silence(of: key, at: start.addingTimeInterval(8)) == 8)
    #expect(book.isStillWorking(key, at: start.addingTimeInterval(5)))
    _ = book.apply(
        .passed("connection_retry", at: start, detail: [:]), to: key, begunIn: 0, at: start.addingTimeInterval(12))
    let early = book.endIfSilent(key, at: start.addingTimeInterval(19))
    let due = book.endIfSilent(key, at: start.addingTimeInterval(20))
    #expect(!early && due)
    guard case .failed(let failure, _)? = book[key] else {
        Issue.record("not ended")
        return
    }
    #expect(failure.reason == MacSilence.noAnswer && failure.canTryAgain && failure.isSameTap)
    #expect(book.silence(of: key, at: start.addingTimeInterval(40)) == nil)
    let again = book.endIfSilent(key, at: start.addingTimeInterval(40))
    #expect(!again)
}

/// After Life sends its plan, over 20 s of silence does not end the action until the server's own `limitSeconds` passes.
@Test func silenceAfterPlanWaitsUntilServerLimit() {
    var book = ActionBook<String>()
    let (key, start) = ("answer:obs_slow", Date(timeIntervalSince1970: 0))
    _ = book.begin(key, at: start)
    _ = book.apply(
        .planned(["recorded", "confirmed"], limitSeconds: 60, at: start.addingTimeInterval(1)),
        to: key, begunIn: 0, at: start.addingTimeInterval(1))
    // 25 s of silence after plan: still running (shows "Still working"), never ended at 20 s.
    let at26 = book.endIfSilent(key, at: start.addingTimeInterval(26))
    #expect(!at26)
    #expect(book[key]?.isRunning == true)
    #expect(book.isStillWorking(key, at: start.addingTimeInterval(26)))
    // Past the server's 60 s limit (1 + 60 = 61 s): now it ends.
    let at61 = book.endIfSilent(key, at: start.addingTimeInterval(61))
    #expect(at61)
    #expect(book[key]?.isRunning == false)
}

/// A plan without an explicit `limitSeconds` keeps the 20 s silence guard so a quiet stream can never hang forever.
@Test func planWithoutLimitStillEndsAfterSilenceGuard() {
    var book = ActionBook<String>()
    let (key, start) = ("answer:obs_nolimit", Date(timeIntervalSince1970: 0))
    _ = book.begin(key, at: start)
    _ = book.apply(
        .planned(["recorded", "confirmed"], limitSeconds: nil, at: start.addingTimeInterval(1)),
        to: key, begunIn: 0, at: start.addingTimeInterval(1))
    let at20 = book.endIfSilent(key, at: start.addingTimeInterval(20))
    #expect(!at20)
    let at21 = book.endIfSilent(key, at: start.addingTimeInterval(21))
    #expect(at21)
    #expect(book[key]?.isRunning == false)
}
