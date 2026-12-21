import Foundation
import LifeWire
import Testing

@Test func agentMenuKeepsInheritanceAndConfirmation() throws {
    func row(_ control: String, current: String, choices: String, live: Bool = false) throws -> Setting {
        let json = """
            {"key":"example","section":"agents","label":"Example","control":{"kind":"\(control)"},
            "choices":[\(choices)],"value":\(current),"hasLiveDefault":\(live),"isChanged":true,"rules":["leaves"]}
            """
        return try JSONDecoder().decode(Setting.self, from: Data(json.utf8))
    }
    let useDefault = #"{"label":"Use setup","value":null}"#
    let selection = #"{"main":{"instanceId":"test","model":"small"}}"#
    let options = useDefault + ",{\"label\":\"Small\",\"value\":" + selection + "}"
    let inherited = try row("page", current: "null", choices: options)
    let selected = try row("page", current: selection, choices: options)
    #expect(inherited.menuChoices?.first?.label == "Use setup")
    #expect(inherited.menuChoices?.last?.value == selected.value)
    #expect(inherited.needsConfirm(to: selected.value))
    #expect(selected.needsConfirm(to: .null))
    #expect(selected.words(selected.value) == "Small")
    #expect(try row("pills", current: "null", choices: options, live: true).menuChoices != nil)
    #expect(try row("pills", current: "null", choices: useDefault, live: true).menuChoices == nil)
    #expect(try row("page", current: "null", choices: "").menuChoices == nil)
}

@Test func accountChangeDiscardsTheOldModelAndEffortUntilACompleteChoiceIsMade() throws {
    let rows = #"""
        [
          {"label":"From setup","value":null},
          {"label":"One","agent":{"account":"First","instanceId":"a","model":"Same · name","modelId":"m"},"value":{"main":{"instanceId":"a","model":"m"}}},
          {"label":"Two","agent":{"account":"Second","instanceId":"b","model":"Same · name","modelId":"m","effort":"Low"},"value":{"main":{"instanceId":"b","model":"m","options":[{"id":"effort","value":"low"}]}}},
          {"label":"Three","agent":{"account":"Second","instanceId":"b","model":"Same · name","modelId":"m","effort":"High"},"value":{"main":{"instanceId":"b","model":"m","options":[{"id":"effort","value":"high"}]}}},
          {"label":"Four","agent":{"account":"Second","instanceId":"b","model":"Simple","modelId":"s"},"value":{"main":{"instanceId":"b","model":"s"}}}
        ]
        """#
    let choices = try JSONDecoder().decode([Setting.Choice].self, from: Data(rows.utf8))
    var menu = AgentMenu(choices: choices, value: choices[1].value)
    #expect(menu.accounts.map { $0.agent?.instanceId } == [nil, "a", "b"])
    #expect(menu.selected == choices[1].value)
    menu.chooseAccount("b")
    #expect(menu.models.map(\.modelId) == ["m", "s"])
    #expect(menu.selected == nil && menu.model == nil)
    menu.chooseModel("m")
    #expect(menu.efforts.map { $0.agent?.effort } == ["Low", "High"])
    menu.chooseEffort(choices[1].value)
    #expect(menu.selected == nil)
    menu.chooseEffort(choices[3].value)
    #expect(menu.selected == choices[3].value)
    menu.chooseModel("s")
    #expect(menu.selected == choices[4].value)
    menu.chooseAccount("a")
    #expect(menu.selected == choices[1].value)
    menu.chooseAccount(nil)
    #expect(menu.selected == .null)
    #expect(AgentMenu(choices: choices, value: .string("removed")).selected == nil)
}
