import Foundation
import LifeNavigation
import LifeSettingsMeta
import LifeWire
import Testing
import Wire

private func choice(_ account: String, _ model: String, _ effort: String) -> Setting.Choice {
    let json = """
        {"label":"\(model) \(effort)","value":{"instanceId":"\(account)","model":"\(model)","effort":"\(effort)"},
         "agent":{"account":"\(account)","instanceId":"\(account)","model":"\(model)","modelId":"\(model)",
         "effort":"\(effort)"}}
        """
    do {
        return try JSONDecoder.wire.decode(Setting.Choice.self, from: Data(json.utf8))
    } catch {
        preconditionFailure("Invalid Setting.Choice fixture: \(error)")
    }
}

private let choices = [
    choice("a", "big", "Low"), choice("a", "big", "Medium"), choice("a", "big", "High"), choice("a", "big", "Max"),
    choice("b", "other", "Medium"), choice("b", "other", "High"),
]

@Test func aTapOnAnotherAccountKeepsItsEffort() {
    let pick = OneAIPick(choices: choices, value: choices[2].value, accountDefaults: .null, running: nil)
    #expect(pick.instanceId == "a")
    #expect(pick.value(onAccount: "b") == choices[5].value)
}

@Test func anEffortTheOtherAccountLacksFallsToMedium() {
    let pick = OneAIPick(choices: choices, value: choices[3].value, accountDefaults: .null, running: nil)
    #expect(pick.value(onAccount: "b") == choices[4].value)
}

@Test func aChoiceNeverMadeFollowsWhatRuns() {
    let pick = OneAIPick(choices: choices, value: .null, accountDefaults: .null, running: "b")
    #expect(pick.instanceId == "b")
    #expect(pick.value(onAccount: "c") == AISelection.account("c"))
}
