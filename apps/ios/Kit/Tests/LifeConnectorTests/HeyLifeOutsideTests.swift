import Foundation
import Glance
import LifeThreadState
import Testing

// What the phone does outside Life for its newest "Hey Life" ask: the commands `HeyLifeLiveActivity` carries out.
// Made-up asks.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)

private func ask(id: UUID = UUID(), _ phase: SpokenAskState.Phase, level: Double? = nil) -> SpokenAskState {
    SpokenAskState(
        id: id, wakes: [.init(start: t0, end: t0.addingTimeInterval(1))], phase: phase,
        joinsUntil: t0.addingTimeInterval(16), level: level)
}

@Test func anActivityTheMacPushedReplacesTheNotificationStandingInForIt() {
    var outside = HeyLifeOutside()
    let listening = ask(.listening)
    _ = outside.follow(listening, now: t0)
    #expect(outside.refused() == [.notify(listening, isFirst: true)])
    #expect(outside.adopted(now: t0) == [.clearNotification, .expireAt(listening.activityEndsAt(now: t0))])
    #expect(outside.mode == .activity)
    var transcribing = listening
    transcribing.phase = .transcribing
    #expect(
        outside.follow(transcribing, now: t0) == [
            .update(transcribing), .expireAt(transcribing.activityEndsAt(now: t0)),
        ])
}

@Test func aNewAskEndsTheOldOneStartsItsOwnAndExpiresWhenNothingMovesItOn() {
    var outside = HeyLifeOutside()
    let listening = ask(.listening)
    #expect(outside.follow(listening, now: t0) == [.endAll(except: listening.id), .start(listening)])
    #expect(outside.started(now: t0) == [.expireAt(listening.activityEndsAt(now: t0))])
    #expect(outside.mode == .activity)

    var answering = listening
    answering.phase = .answering(entry: 3, step: "Reading mail")
    let now = t0.addingTimeInterval(30)
    let endsAt = now.addingTimeInterval(SpokenAskState.answeringStaleAfter + HeyLifeActivityStep.endStays)
    #expect(outside.follow(answering, now: now) == [.update(answering), .expireAt(endsAt)])
    // A timer firing early does nothing; once due, the activity goes as it shows stale.
    #expect(outside.expire(now: endsAt.addingTimeInterval(-1)) == [])
    #expect(outside.expire(now: endsAt) == [.end(answering.shown(isStale: true), stays: nil)])
    #expect(outside.mode == .idle)
    #expect(outside.follow(answering, now: endsAt) == [])
}

@Test func aDelayKeepsTheActivityAndAnAnswerEndsOnceJoinWindowCloses() {
    var outside = HeyLifeOutside()
    let id = UUID()
    _ = outside.follow(ask(id: id, .listening), now: t0)
    _ = outside.started(now: t0)
    let dropped = ask(id: id, .ended(.pendantDropped))
    let now = t0.addingTimeInterval(5)
    #expect(
        outside.follow(dropped, now: now)
            == [.update(dropped), .expireAt(now.addingTimeInterval(HeyLifeActivityStep.endStays))])
    // Answering while joinsUntil (t0 + 16) is still open keeps the local activity alive as a nonterminal update.
    let answered = ask(id: id, .answered(entry: 4, firstLine: "Done."))
    #expect(outside.follow(answered, now: now) == [.update(answered), .expireAt(answered.joinsUntil)])
    #expect(outside.mode == .activity)
    // Once joinsUntil passes, expiring ends the activity cleanly with answerStays.
    #expect(outside.expire(now: answered.joinsUntil) == [.end(answered, stays: HeyLifeActivityStep.answerStays)])
    #expect(outside.mode == .idle)
    #expect(outside.expire(now: now.addingTimeInterval(3600)) == [])
}

@Test func cancellingANewerAskNeverStartsAnActivityForTheOldAnswer() {
    var outside = HeyLifeOutside()
    let newer = ask(.listening)
    let answered = ask(.answered(entry: 4, firstLine: "Done."))
    _ = outside.follow(newer, now: t0)
    _ = outside.started(now: t0)
    #expect(outside.follow(answered, now: t0) == [.endAll(except: answered.id)])
    #expect(outside.mode == .idle)
    // The notification standing in for the cancelled one goes too.
    let next = ask(.listening)
    _ = outside.follow(next, now: t0)
    _ = outside.refused()
    #expect(outside.follow(answered, now: t0) == [.clearNotification, .endAll(except: answered.id)])
    // Speaking on after the old answer starts one again.
    var spokeOn = answered
    spokeOn.phase = .listening
    #expect(outside.follow(spokeOn, now: t0) == [.endAll(except: nil), .start(spokeOn)])
}

@Test func cancellingANewerAskShowsTheOldOneAgainWhileItsWorkGoesOn() {
    let answered = ask(.answered(entry: 4, firstLine: "On it."))
    for isWorkRunning in [true, nil] {
        var outside = HeyLifeOutside()
        _ = outside.follow(ask(.listening), now: t0)
        _ = outside.started(now: t0)
        let commands = outside.follow(answered, sight: .init(isWorkRunning: isWorkRunning), now: t0)
        #expect(commands == [.endAll(except: answered.id), .start(answered)])
    }
}

@Test func refusedTheNotificationCarriesTheAskOnePhaseAtATime() {
    var outside = HeyLifeOutside()
    let id = UUID()
    let listening = ask(id: id, .listening, level: 0.2)
    _ = outside.follow(listening, now: t0)
    #expect(outside.refused() == [.notify(listening, isFirst: true)])
    // A level alone is no news for a notification.
    let louder = ask(id: id, .listening, level: 0.8)
    #expect(outside.follow(louder, now: t0.addingTimeInterval(5)) == [])
    let transcribing = ask(id: id, .transcribing)
    #expect(outside.follow(transcribing, now: t0.addingTimeInterval(20)) == [.notify(transcribing, isFirst: false)])
    #expect(outside.expire(now: t0.addingTimeInterval(9999)) == [])
    // The thread started over: the notification goes.
    #expect(outside.follow(nil, now: t0.addingTimeInterval(30)) == [.clearNotification])
}

@Test func aStateTheMacPushesKeepsTheLiveWordsThePhoneHeard() {
    var outside = HeyLifeOutside()
    var listening = ask(.listening)
    listening.words = "Book a table"
    _ = outside.follow(listening, now: t0)
    // Not showing an activity yet: nothing to merge into.
    #expect(outside.pushed(ask(id: listening.id, .listening), now: t0) == [])
    _ = outside.adopted(now: t0)
    // The Mac's state has no words: they go back at once, the rest of its state stands.
    var pushed = ask(id: listening.id, .transcribing)
    var merged = pushed
    merged.words = "Book a table"
    #expect(outside.pushed(pushed, now: t0) == [.update(merged)])
    // Each push without words gets them back; the phone's own update, which has them, changes nothing (no loop).
    #expect(outside.pushed(pushed, now: t0) == [.update(merged)])
    #expect(outside.pushed(merged, now: t0) == [])
    pushed.words = "Book a table for two"
    #expect(outside.pushed(pushed, now: t0) == [])
    // Once Life has his ask, his words no longer show: nothing to put back.
    #expect(outside.pushed(ask(id: listening.id, .answering(entry: 3, step: nil)), now: t0) == [])
    // Another ask's state is not this one's.
    #expect(outside.pushed(ask(.transcribing), now: t0) == [])
}

@Test func aLateVerdictCannotReplaceNewSpeech() {
    var asks = SpokenAsks()
    let wake = SpokenAskState.Wake(start: t0, end: t0.addingTimeInterval(1))
    let id = SpokenAskState.id(wakeStart: t0)
    let cut = t0.addingTimeInterval(4)
    asks.heard(wake, joinGap: 15)
    asks.speechEnded(wakeStart: t0, at: cut)
    asks.checking(ask: id, .missedWake, cut)
    asks.uploaded(through: cut)
    asks.computerTranscribing(ask: id)
    #expect(asks.shown.map { HeyLifePresentation($0).title } == "Missed “Hey Life”. Checking the recording…")
    asks.heard(level: 1, at: t0.addingTimeInterval(6), joinGap: 15)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(8))
    asks.checking(ask: id, .missedWake, cut)
    #expect(asks.shown?.waitingOn == .sending)
}

@Test(arguments: [HeyLifeWait.confirming, .missedWake, .recording])
func aPushArrivingMidCheckKeepsTheCheckSaid(wait: HeyLifeWait) {
    var outside = HeyLifeOutside()
    var checking = ask(.transcribing)
    checking.waitingOn = wait
    _ = outside.follow(checking, now: t0)
    _ = outside.adopted(now: t0)
    let pushed = ask(id: checking.id, .transcribing)
    #expect(outside.pushed(pushed, now: t0) == [.update(checking)])
    // No check in flight: the computer's "transcribing" replaces "sending".
    var sending = checking
    sending.waitingOn = .sending
    _ = outside.follow(sending, now: t0.addingTimeInterval(1))
    #expect(outside.pushed(pushed, now: t0.addingTimeInterval(1)) == [])
}

@Test func theNotificationFollowsWhatIsWaitedOn() {
    var outside = HeyLifeOutside()
    var waiting = ask(.transcribing)
    waiting.waitingOn = .confirming
    _ = outside.follow(waiting, now: t0)
    #expect(outside.refused() == [.notify(waiting, isFirst: true)])
    for (seconds, wait) in [(1.0, HeyLifeWait.sending), (2, nil)] {
        waiting.waitingOn = wait
        #expect(
            outside.follow(waiting, now: t0.addingTimeInterval(seconds)) == [.notify(waiting, isFirst: false)])
    }
    // His words sent, then held: the notification stops saying Life answers them.
    waiting.sent = "Book a table"
    #expect(outside.follow(waiting, now: t0.addingTimeInterval(3)) == [.notify(waiting, isFirst: false)])
    waiting.sendHeld = "Waiting for a connection"
    #expect(outside.follow(waiting, now: t0.addingTimeInterval(4)) == [.notify(waiting, isFirst: false)])
}

@Test func theSameWakeTakenUpAgainKeepsWhatTheComputerHas() {
    var asks = SpokenAsks()
    let wake = SpokenAskState.Wake(start: t0, end: t0.addingTimeInterval(1))
    asks.heard(wake, joinGap: 15)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(4))
    asks.uploaded(through: t0.addingTimeInterval(4))
    asks.heard(wake, joinGap: 15)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(4))
    #expect(asks.shown?.phase == .transcribing && asks.shown?.waitingOn == nil)
}

@Test func newSpeechInTheSameWakeIsSentToTheComputerAgain() {
    var asks = SpokenAsks()
    let wake = SpokenAskState.Wake(start: t0, end: t0.addingTimeInterval(1))
    asks.heard(wake, joinGap: 15)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(4))
    asks.uploaded(through: t0.addingTimeInterval(4))
    asks.heard(wake, joinGap: 15)
    asks.heard(level: 1, at: t0.addingTimeInterval(6), joinGap: 15)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(8))
    #expect(asks.shown?.waitingOn == .sending)
}

@Test func aWaitLeftByAnEarlierRunOfTheAppIsNotSaid() {
    var outside = HeyLifeOutside()
    let listening = ask(.listening)
    _ = outside.follow(listening, now: t0)
    _ = outside.adopted(now: t0)
    var left = ask(id: listening.id, .transcribing)
    left.waitingOn = .confirming
    #expect(outside.pushed(left, now: t0) == [.update(listening)])
}

@Test func aSecondWakeForgetsTheFirstSpeechsCheckAndUpload() {
    var asks = SpokenAsks()
    let id = SpokenAskState.id(wakeStart: t0)
    asks.heard(.init(start: t0, end: t0.addingTimeInterval(1)), joinGap: 15)
    asks.checking(ask: id, .confirming, t0.addingTimeInterval(4))
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(4))
    asks.uploaded(through: t0.addingTimeInterval(4))
    #expect(asks.shown?.waitingOn == .confirming)
    let second = t0.addingTimeInterval(6)
    asks.heard(.init(start: second, end: second.addingTimeInterval(1)), joinGap: 15)
    asks.speechEnded(wakeStart: second, at: second.addingTimeInterval(3))
    #expect(asks.shown?.id == id && asks.shown?.waitingOn == .sending)
}

@Test func eachWaitHasItsOwnWords() {
    var waiting = ask(.transcribing)
    let titles = [HeyLifeWait.confirming, .sending, nil].map { wait in
        waiting.waitingOn = wait
        return HeyLifePresentation(waiting).title
    }
    #expect(titles == ["Confirming it’s you…", "Sending it to your computer…", "Transcribing…"])
}

@Test func sendingEndsWhenTheUploadsReachThePastOfHisSpeechOrTheComputerSaysSo() {
    var asks = SpokenAsks()
    asks.heard(.init(start: t0, end: t0.addingTimeInterval(1)), joinGap: 15)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(4))
    #expect(asks.shown?.waitingOn == .sending)
    asks.uploaded(through: t0.addingTimeInterval(2))
    #expect(asks.shown?.waitingOn == .sending)
    var byUpload = asks
    byUpload.uploaded(through: t0.addingTimeInterval(4))
    #expect(byUpload.shown?.phase == .transcribing && byUpload.shown?.waitingOn == nil)
    asks.computerTranscribing(ask: SpokenAskState.id(wakeStart: t0))
    #expect(asks.shown?.waitingOn == nil)
}

@Test func stalePushAndRemoteEndNeverKillActiveContinuationOrNewerSpeech() {
    var outside = HeyLifeOutside()
    let id = UUID()
    var listening = ask(id: id, .listening)
    listening.words = "and check the hotel"
    listening.isContinuation = true
    _ = outside.follow(listening, now: t0)
    _ = outside.started(now: t0)
    // A stale push for an earlier answered entry cannot overwrite active continuation speech.
    let staleAnswer = ask(id: id, .answered(entry: 1, firstLine: "Sunny."))
    #expect(outside.pushed(staleAnswer, now: t0.addingTimeInterval(1)) == [.update(listening)])
    // If an older entry's remote APNs `end` kills the activity while newer speech is still active, recover at once.
    #expect(outside.activityEnded(id: id, now: t0.addingTimeInterval(2)) == [.start(listening)])
    #expect(outside.mode == .starting)
    // If the app is in background and Activity.request is refused, local notification carries the active speech.
    #expect(outside.refused() == [.notify(listening, isFirst: true)])
    #expect(outside.mode == .notification)
    // Once a newer continuation entry answers and its join window closes, it ends cleanly.
    _ = outside.adopted(now: t0.addingTimeInterval(3))
    let answered2 = ask(id: id, .answered(entry: 2, firstLine: "Hotel booked."))
    #expect(
        outside.follow(answered2, now: t0.addingTimeInterval(4))
            == [.update(answered2), .expireAt(answered2.joinsUntil)])
    #expect(
        outside.follow(answered2, now: answered2.joinsUntil) == [
            .end(answered2, stays: HeyLifeActivityStep.answerStays)
        ])
    #expect(outside.mode == .idle)
    // Remote end for an already-final ask stays idle and starts nothing.
    #expect(outside.activityEnded(id: id, now: answered2.joinsUntil.addingTimeInterval(1)) == [])
    // Speaking again within a reopened window restarts cleanly from idle.
    var listening3 = ask(id: id, .listening)
    listening3.isContinuation = true
    #expect(outside.follow(listening3, now: t0.addingTimeInterval(6)) == [.endAll(except: nil), .start(listening3)])
    #expect(outside.mode == .starting)
}

@Test func deliberateUserDismissalIsNeverRevivedForThatAsk() {
    var outside = HeyLifeOutside()
    let id = UUID()
    let listening = ask(id: id, .listening)
    _ = outside.follow(listening, now: t0)
    _ = outside.started(now: t0)
    // User deliberately swipes away the Live Activity.
    #expect(outside.activityDismissed(id: id) == [])
    #expect(outside.mode == .idle)
    // Later level updates, transcribing, or continuation speech for the same ask MUST NOT revive it!
    var louder = listening
    louder.level = 0.9
    #expect(outside.follow(louder, now: t0.addingTimeInterval(2)) == [])
    var continuation = ask(id: id, .listening)
    continuation.isContinuation = true
    continuation.words = "and check the hotel"
    #expect(outside.follow(continuation, now: t0.addingTimeInterval(4)) == [])
    #expect(outside.activityEnded(id: id, now: t0.addingTimeInterval(5)) == [])
    #expect(outside.mode == .idle)
    // A genuinely new ask starts fresh.
    let nextAsk = ask(.listening)
    #expect(outside.follow(nextAsk, now: t0.addingTimeInterval(20)) == [.endAll(except: nextAsk.id), .start(nextAsk)])
    #expect(outside.mode == .starting)
}

@Test func olderEntryPushNeverOverwritesNewerEntryState() {
    var outside = HeyLifeOutside()
    let id = UUID()
    _ = outside.follow(ask(id: id, .listening), now: t0)
    _ = outside.started(now: t0)
    let newer = ask(id: id, .answering(entry: 5, step: "Checking hotels"))
    _ = outside.follow(newer, now: t0.addingTimeInterval(2))
    let older = ask(id: id, .answered(entry: 4, firstLine: "Flight at 9."))
    #expect(outside.pushed(older, now: t0.addingTimeInterval(3)) == [.update(newer)])
}
