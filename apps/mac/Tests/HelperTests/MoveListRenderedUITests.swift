import Foundation
import LifeAppCore
import Testing
@testable import LifeApp

@MainActor
@Suite(.serialized)
internal struct MoveListRenderedUITests {
    @Test("After a move, one list: what works is ticked, what is left has its button, what failed says so")
    func rendersWhatIsLeft() async throws {
        let page = try Page(
            info: ["started": true, "moveUnfinished": true], step: .move,
            run: { args in
                guard args == ["move", "summary"] else { return (0, "{}", "") }
                return (
                    0,
                    """
                    {"brought":"Memory, messages and recordings came with it.","lines":[
                    {"id":"google","name":"Google","state":"done","act":"Sign in","step":"sources"},
                    {"id":"network:whatsapp","name":"WhatsApp","state":"todo","act":"Link","step":"messaging"},
                    {"id":"ai","name":"Claude","state":"todo","act":"Sign in","step":"ai"},
                    {"id":"apps","name":"Paired apps","state":"failed","act":"Pair","step":"pair"},
                    {"id":"one_password","name":"1Password","state":"todo"},
                    {"id":"plugins","name":"Plugins","state":"todo"},
                    {"id":"others","name":"1Password, plugins and Connected Lives","state":"unknown","isOptional":true}]}
                    """, ""
                )
            })
        defer { page.close() }
        page.setup.openMove(mode: .restored)
        await page.show { page.button("Finish later") != nil && page.says("WhatsApp") }
        #expect(page.says("Your Life is here"))
        #expect(page.button("Link, WhatsApp") != nil)
        #expect(page.button("Sign in, Google") == nil, "what works has no button")
        #expect(page.says("It didn’t come over"))
        #expect(page.says("In Settings on your phone"))
        #expect(page.says("Add their keys again in Terminal"))
        #expect(page.says("If you used them"))
        try await page.capture("move-list")
    }

    @Test("Move stages render server-added stages, missing labels, and unknown stage indices")
    func rendersMoveStagesFromServer() {
        let base = ["Stopping background services", "Saving memory and archive"]
        let added = base + ["Checking restored index"]
        let rowsWithAdded = MoveStageListView.rows(stages: added, current: 2, detail: nil)
        #expect(rowsWithAdded.count == 3)
        #expect(rowsWithAdded[0].state == .done)
        #expect(rowsWithAdded[1].state == .done)
        #expect(rowsWithAdded[2] == MoveStageRow(label: "Checking restored index", state: .current, detail: nil))

        let missingRows = MoveStageListView.rows(stages: [], current: 1, detail: "Unpacking memory and archive")
        #expect(missingRows == [MoveStageRow(label: "Unpacking memory and archive", state: .current, detail: nil)])
        #expect(MoveStageListView.rows(stages: [], current: 0, detail: nil).isEmpty)

        let unknownRows = MoveStageListView.rows(stages: base, current: 7, detail: "Compacting snapshot")
        #expect(unknownRows.last == MoveStageRow(label: "Compacting snapshot", state: .current, detail: nil))
    }
}
