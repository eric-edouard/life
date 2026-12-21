import CaptureTypes
import Foundation
import Glance
import Incidents
import Testing

// What carried his words live stopping, as a "Hey Life" ask still listening ends.

private let pendant = UUID()

private func status(_ connection: ConnectionState, isOmiLive: Bool = false) -> CaptureStatus {
    var status = CaptureStatus()
    status.connection = connection
    status.isOmiLive = isOmiLive
    return status
}

@Test func theLinkDroppingOrLiveAudioEndingLosesHisWordsAndNothingElseDoes() {
    let ready = status(.ready(pendant))
    #expect(status(.bluetoothOff).liveWordsLost(after: ready) == .pendantDropped)
    #expect(status(.disconnected(pendant, .linkLost(nil))).liveWordsLost(after: ready) == .pendantDropped)
    // An Omi let go between drains rests: not a loss.
    #expect(status(.resting(pendant)).liveWordsLost(after: ready) == nil)
    #expect(status(.ready(pendant)).liveWordsLost(after: status(.ready(pendant), isOmiLive: true)) == .liveLost)
    #expect(status(.ready(pendant), isOmiLive: true).liveWordsLost(after: ready) == nil)
    // Not ready before: nothing was carrying his words.
    #expect(status(.bluetoothOff).liveWordsLost(after: status(.connecting(pendant))) == nil)
}
