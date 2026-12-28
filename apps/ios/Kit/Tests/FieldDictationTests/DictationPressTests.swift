import FieldDictation
import Testing

@Test func aTapStartsARunAndKeepsItGoingAndTheNextTapStopsIt() {
    var press = DictationPress()
    #expect(press.press(at: 0, isRunning: false) == .start)
    #expect(press.release(at: 0.08) == nil, "an 80 ms tap starts on press and keeps the run going")
    #expect(press.press(at: 2, isRunning: true) == nil)
    #expect(press.release(at: 2.08) == .stop)
}

@Test func aHoldTalksWhileHeldAndLettingGoStopsWithoutSending() {
    var press = DictationPress()
    #expect(press.press(at: 0, isRunning: false) == .start)
    press.held(since: 0)
    #expect(press.isHolding)
    #expect(press.release(at: 1.5) == .stop, "the words land, nothing is sent")
    #expect(!press.isDown && !press.isHolding)

    // Even if the hold timer hasn't fired yet, releasing past `holdAfter` stops and never sends.
    #expect(press.press(at: 2, isRunning: false) == .start)
    #expect(press.release(at: 2.5) == .stop)
    #expect(!press.isDown && !press.isHolding)
}

@Test func aLateTimerFromAnEarlierTouchNeverMakesAHold() {
    var press = DictationPress()
    _ = press.press(at: 0, isRunning: false)
    _ = press.release(at: 0.1)
    _ = press.press(at: 0.2, isRunning: true)
    press.held(since: 0)
    #expect(!press.isHolding)
}

@Test func duplicatePressAndUnmatchedReleaseAreIgnored() {
    var press = DictationPress()
    #expect(press.release(at: 0) == nil)
    #expect(press.press(at: 1, isRunning: false) == .start)
    #expect(press.press(at: 1.1, isRunning: true) == nil)
    #expect(press.release(at: 1.2) == nil)
    #expect(press.release(at: 1.3) == nil)
}

@Test func anAccidentalTouchTheSystemTakesDropsItsRunAndNeverStopsAnother() {
    var press = DictationPress()
    _ = press.press(at: 0, isRunning: false)
    #expect(press.takenAway() == .cancel, "a scroll that began on the microphone writes nothing")
    _ = press.press(at: 1, isRunning: true)
    #expect(press.takenAway() == .stop)
    _ = press.press(at: 2, isRunning: false)
    press.held(since: 2)
    #expect(press.takenAway() == .stop, "what he said while holding lands")
    #expect(press.takenAway() == nil)
    #expect(press.release(at: 3) == nil)
}
