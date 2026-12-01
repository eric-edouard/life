import AudioPipeline
import Testing
import Timeline

private func at(_ seconds: Int64) -> CaptureInstant { CaptureInstant(millis: 1_790_000_000_000 + seconds * 1000) }

@Test func onlyRoutesIntoTheRoomCountAsOutLoud() {
    #expect(PlaybackQuiet.isOutLoud([("Speaker", "Speaker")]))
    #expect(PlaybackQuiet.isOutLoud([("AirPlay", "Living Room")]))
    #expect(PlaybackQuiet.isOutLoud([("CarAudio", "CarPlay")]))
    #expect(PlaybackQuiet.isOutLoud([("BluetoothA2DPOutput", "JBL Flip 6")]))
    #expect(PlaybackQuiet.isOutLoud([("Headphones", "Headphones"), ("AirPlay", "Kitchen")]), "any output out loud")
    #expect(!PlaybackQuiet.isOutLoud([("BluetoothA2DPOutput", "Dave's AirPods Pro")]))
    #expect(!PlaybackQuiet.isOutLoud([("BluetoothA2DPOutput", "Bose QC Ultra Headphones")]))
    #expect(!PlaybackQuiet.isOutLoud([("Headphones", "Headphones")]))
    #expect(!PlaybackQuiet.isOutLoud([("BluetoothHFP", "Car kit")]), "a call headset")
    #expect(!PlaybackQuiet.isOutLoud([("Receiver", "Receiver")]))
    #expect(!PlaybackQuiet.isOutLoud([]))
}

@Test func aSpanOpensOutLoudGrowsWhilePlayingAndClosesPadded() throws {
    var quiet = PlaybackQuiet()
    let idle = quiet.update(outLoud: false, isPlaying: true, isSpeaking: false, at: at(0))
    #expect(idle == nil, "paused or in headphones: nothing")
    let openedUpdate = quiet.update(outLoud: true, isPlaying: true, isSpeaking: false, at: at(10))
    let opened = try #require(openedUpdate)
    #expect(opened.change == .opened)
    #expect(opened.span == at(8)..<at(40), "padded before, stored ahead past the next refresh")
    let early = quiet.update(outLoud: true, isPlaying: true, isSpeaking: false, at: at(20))
    #expect(early == nil, "too soon to store again")
    let extendedUpdate = quiet.update(outLoud: true, isPlaying: true, isSpeaking: false, at: at(25))
    let extended = try #require(extendedUpdate)
    #expect(extended.change == .extended)
    #expect(extended.span == at(8)..<at(55), "same start, so it replaces the stored one")
    let closedUpdate = quiet.update(outLoud: false, isPlaying: true, isSpeaking: false, at: at(50))
    let closed = try #require(closedUpdate)
    #expect(closed.change == .closed)
    #expect(closed.span == at(8)..<at(52))
    let after = quiet.update(outLoud: false, isPlaying: true, isSpeaking: false, at: at(60))
    #expect(after == nil)
    // Out loud again: a new span.
    let reopened = quiet.update(outLoud: true, isPlaying: true, isSpeaking: false, at: at(90))
    #expect(reopened?.span.lowerBound == at(88))
}

@Test func aSpokenPhraseKeepsOneQuietSpanAcrossRouteChanges() {
    var quiet = PlaybackQuiet()
    let start = quiet.update(outLoud: false, isPlaying: false, isSpeaking: true, at: at(1))
    #expect(start?.change == .opened)
    #expect(start?.span == at(-1)..<at(31))
    #expect(quiet.update(outLoud: true, isPlaying: false, isSpeaking: true, at: at(2)) == nil)
    #expect(quiet.update(outLoud: false, isPlaying: false, isSpeaking: true, at: at(3)) == nil)
    let end = quiet.update(outLoud: true, isPlaying: false, isSpeaking: false, at: at(4))
    #expect(end?.change == .closed)
    #expect(end?.span == at(-1)..<at(6))
}

@Test func speechHasOnlyTheTimeRemainingInItsDurableReservation() throws {
    var quiet = PlaybackQuiet()
    let firstUpdate = quiet.update(outLoud: false, isPlaying: false, isSpeaking: true, at: at(0))
    let first = try #require(firstUpdate)
    let renewalUpdate = quiet.update(outLoud: false, isPlaying: false, isSpeaking: true, at: at(15))
    let renewal = try #require(renewalUpdate)
    // A delayed initial save leaves less time; an unsaved renewal cannot extend it.
    #expect(PlaybackQuiet.speechMillisRemaining(until: first.span.upperBound, at: at(20)) == 8_000)
    #expect(PlaybackQuiet.speechMillisRemaining(until: first.span.upperBound, at: at(28)) == 0)
    #expect(PlaybackQuiet.speechMillisRemaining(until: first.span.upperBound, at: at(31)) < 0)
    #expect(PlaybackQuiet.speechMillisRemaining(until: renewal.span.upperBound, at: at(28)) == 15_000)
    let clock = ContinuousClock.now
    let durableEnd = clock + .milliseconds(PlaybackQuiet.speechMillisRemaining(until: first.span.upperBound, at: at(0)))
    #expect(!PlaybackQuiet.canSpeak(until: nil, at: clock), "initial write not confirmed")
    #expect(PlaybackQuiet.canSpeak(until: durableEnd, at: clock + .seconds(20)))
    #expect(!PlaybackQuiet.canSpeak(until: durableEnd, at: clock + .seconds(28)), "renewal stalled or failed")
    #expect(!PlaybackQuiet.canSpeak(until: durableEnd, at: clock + .seconds(31)), "initial write arrived too late")
}
