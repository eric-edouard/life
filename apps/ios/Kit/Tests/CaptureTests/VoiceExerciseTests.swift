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
