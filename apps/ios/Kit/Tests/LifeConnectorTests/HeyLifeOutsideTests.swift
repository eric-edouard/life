import Foundation
import Glance
import Testing

// What the phone does outside Life for its newest "Hey Life" ask: the commands `HeyLifeLiveActivity` carries out.
// Made-up asks.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)

private func ask(id: UUID = UUID(), _ phase: HeyLifeState.Phase, level: Double? = nil) -> HeyLifeState {
    HeyLifeState(
        id: id, wakes: [.init(start: t0, end: t0.addingTimeInterval(1))], phase: phase,
        joinsUntil: t0.addingTimeInterval(16), level: level)
}

@Test func aLaunchEndsStaleLeftoversAndKeepsTheLiveActivityAPushStarted() {
    #expect(HeyLifeOutside().launched() == [.endStale, .clearNotification])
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
    let endsAt = now.addingTimeInterval(HeyLifeState.answeringStaleAfter + HeyLifeActivityStep.endStays)
    #expect(outside.follow(answering, now: now) == [.update(answering), .expireAt(endsAt)])
    // A timer firing early does nothing; once due, the activity goes as it shows stale.
    #expect(outside.expire(now: endsAt.addingTimeInterval(-1)) == [])
    #expect(outside.expire(now: endsAt) == [.end(answering.shown(isStale: true), stays: nil)])
    #expect(outside.mode == .idle)
    #expect(outside.follow(answering, now: endsAt) == [])
}

@Test func aDelayKeepsTheActivityAndAnAnswerEndsIt() {
    var outside = HeyLifeOutside()
    let id = UUID()
    _ = outside.follow(ask(id: id, .listening), now: t0)
    _ = outside.started(now: t0)
    let dropped = ask(id: id, .ended(.pendantDropped))
    let now = t0.addingTimeInterval(5)
    #expect(
        outside.follow(dropped, now: now)
            == [.update(dropped), .expireAt(now.addingTimeInterval(HeyLifeActivityStep.endStays))])
    let answered = ask(id: id, .answered(entry: 4, firstLine: "Done."))
    #expect(outside.follow(answered, now: now) == [.end(answered, stays: HeyLifeActivityStep.answerStays)])
    #expect(outside.expire(now: now.addingTimeInterval(3600)) == [])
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
