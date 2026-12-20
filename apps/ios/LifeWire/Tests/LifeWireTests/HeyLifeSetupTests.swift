import Foundation
import LifeWire
import Testing

@Test func instantFeedbackEnablesOnlyDetectionWithoutConfirmingOtherPermissions() throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let body = try encoder.encode(SettingChangeRequest.enableHeyLife)
    #expect(String(decoding: body, as: UTF8.self) == #"{"changes":[{"key":"voice.heyLife","value":true}]}"#)
}
