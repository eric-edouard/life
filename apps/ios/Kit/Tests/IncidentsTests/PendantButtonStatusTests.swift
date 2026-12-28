import Incidents
import Testing

@Test func pendantMarkUsesOnlyRecordingAndLiveListening() {
    #expect(PendantButtonStatus(isRecording: true, isListening: false) == .recording)
    #expect(PendantButtonStatus(isRecording: false, isListening: false) == .idle)
    #expect(PendantButtonStatus(isRecording: nil, isListening: false) == .unknown)
    #expect(PendantButtonStatus(isRecording: true, isListening: true) == .listening)
    #expect(PendantButtonStatus(isRecording: false, isListening: true) == .listening)
}
