import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation
@testable import LifeSettingsMeta

private func settings(_ values: [String]) throws -> [Setting] {
    let rows = zip(SettingsMap.speakerNames, values).map {
        #"{"key":"\#($0)","label":"\#($0)","section":"pendant","value":\#($1),"default":false,"isChanged":false}"#
    }
    let json = #"{"sections":[],"settings":[\#(rows.joined(separator: ","))]}"#
    return try JSONDecoder.json().decode(SettingsView.self, from: Data(json.utf8)).settings
}

@Test func threeSwitchesReadAsOneChoice() throws {
    #expect(SpeakerNames(try settings(["false", "false", "false"])) == .off)
    #expect(SpeakerNames(try settings(["true", "false", "false"])) == .named)
    #expect(SpeakerNames(try settings(["true", "true", "true"])) == .suggestions)
    // Any other mix is his own, never rounded to a neighbour.
    #expect(SpeakerNames(try settings(["true", "true", "false"])) == .custom)
    #expect(SpeakerNames(try settings(["true", "false"])) == nil)
    #expect(SpeakerNames([]) == nil)
    for choice in SpeakerNames.allCases where choice != .custom {
        #expect(SpeakerNames(try settings((choice.isOn ?? []).map { "\($0)" })) == choice)
    }
}
