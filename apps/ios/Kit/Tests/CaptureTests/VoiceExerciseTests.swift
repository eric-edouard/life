import PendantProtocol
import CaptureTypes
import Foundation
import Testing

@Test func firstPendantOffersRecognitionAfterSkippingPhoneSetup() {
    let phone = VoiceInvitation(server: "first", hasPendant: false)
    let pendant = VoiceInvitation(server: "first", hasPendant: true)
    #expect(phone.dismissalID == "first")
    #expect(pendant.dismissalID != phone.dismissalID)
    #expect(pendant.dismissalID == VoiceInvitation(server: "first", hasPendant: true).dismissalID)
    #expect(pendant.dismissalID != VoiceInvitation(server: "other", hasPendant: true).dismissalID)
}

@Test func voiceExerciseRequiresFreshSettlementAndUninterruptedRecording() throws {
    let id = UUID()
    let now = Date.now
    var state = CaptureStatus()
    state.deviceKind = .omi
    state.connection = .resting(id)
    func begin() -> VoiceExercise? {
        VoiceExercise(status: state, paired: id, kind: .omi, syncedSince: now)
    }
    state.sync = .failed(.noReply)
    #expect(begin() == nil)
    state.sync = .caughtUp(at: now.addingTimeInterval(-1))
    #expect(begin() == nil)
    state.sync = .caughtUp(at: now)
    let exercise = try #require(begin())
    #expect(!exercise.canSpeak(state, paired: UUID()))
    state.linksUp += 1
    #expect(!exercise.canSpeak(state, paired: id))
    state.connection = .ready(id)
    #expect(begin() == nil)
    state.deviceKind = .limitless
    state.recording = .paused(confirmedAt: now)
    #expect(VoiceExercise(status: state, paired: id, kind: .limitless, syncedSince: now) == nil)
    state.recording = .recording(confirmedAt: now)
    #expect(VoiceExercise(status: state, paired: id, kind: .limitless, syncedSince: now) != nil)
}

@Test func wakeGuideResumesFromRecordingTimeAndFinishesBeforeCap() {
    let start = Date(timeIntervalSince1970: 100)
    func cue(_ seconds: Double) -> WakeCue {
        WakeCue(start: start, now: start.addingTimeInterval(seconds))
    }
    #expect(cue(0) == .speak(1))
    #expect(cue(2.99) == .speak(1))
    #expect(cue(3) == .pause(1))
    #expect(cue(4) == .speak(2))
    #expect(cue(7) == .pause(2))
    #expect(cue(8) == .speak(3))
    #expect(cue(10.99) == .speak(3))
    #expect(cue(11) == .finished)
    #expect(cue(18) == .finished)
    #expect((3..<20).contains(WakeCue.duration))
}

@Test func concurrentVoiceOffersRespectSaveRemovalAndPairingReset() {
    var checks = VoiceProfileChecks()
    let inbox = checks.begin()
    let pendant = checks.begin()
    let saved = checks.begin()
    checks.resolve(saved, hasProfile: true)
    checks.resolve(pendant, hasProfile: false)
    checks.resolve(inbox, hasProfile: false)
    #expect(checks.hasProfile == true)
    let oldReady = checks.begin()
    let removed = checks.begin()
    checks.resolve(removed, hasProfile: false)
    checks.resolve(oldReady, hasProfile: true)
    #expect(checks.hasProfile == false)
    let oldServer = checks.begin()
    checks.reset()
    checks.resolve(oldServer, hasProfile: true)
    #expect(checks.hasProfile == nil)
}

@Test func preflightOnlyReusesTheFreshLinkedDevice() throws {
    let id = UUID()
    let now = Date.now
    var state = CaptureStatus()
    state.deviceKind = .omi
    #expect(VoicePreflight(status: state, paired: id, kind: .omi, now: now) == nil)
    state.connection = .ready(id)
    let request = try #require(VoicePreflight(status: state, paired: id, kind: .omi, now: now))
    func matches(_ seconds: Double, paired: UUID? = nil, kind: DeviceKind = .omi) -> Bool {
        request.matches(state, paired: paired ?? id, kind: kind, now: now.addingTimeInterval(seconds))
    }
    #expect(matches(0))
    state.connection = .resting(id)
    #expect(matches(15))
    #expect(!matches(15.1))
    #expect(!matches(-1))
    #expect(!matches(1, paired: UUID()))
    #expect(!matches(1, kind: .limitless))
    state.sync = .failed(.noReply)
    #expect(!matches(1))
    state.sync = .caughtUp(at: now)
    let fresh = VoicePreflight(status: state, paired: id, kind: .omi, now: now.addingTimeInterval(10))
    #expect(fresh?.requested == now)
    #expect(VoicePreflight(status: state, paired: id, kind: .omi, now: now.addingTimeInterval(16)) == nil)
    state.linksUp += 1
    #expect(!matches(1))
}
