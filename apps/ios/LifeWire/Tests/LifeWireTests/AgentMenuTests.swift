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
