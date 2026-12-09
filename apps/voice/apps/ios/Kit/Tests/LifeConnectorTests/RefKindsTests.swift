import Foundation
import Testing

@testable import LifeConnector

/// ref-kinds-are-the-servers: every ref the server's grammar reads (`ref_kinds.json`, written by `refs.test.ts`) is the
/// same kind, part and thread on the phone, `chat` included; a project's or an area's read opens as a read, not a card.
@Test func everyRefIsTheKindTheServerReads() throws {
    struct Row: Decodable {
        let ref: String
        let kind: String
        let part: String?
        let thread: Bool
    }
    let rows = try JSONDecoder().decode([Row].self, from: Data(wireText("life/ref_kinds.json").utf8))
    #expect(rows.contains { $0.kind == "chat" })
    for row in rows {
        let read = LifeRef(row.ref)
        #expect(read.kind.rawValue == row.kind, "\(row.ref)")
        #expect(read.part == row.part, "\(row.ref)")
        #expect(read.isThread == row.thread, "\(row.ref)")
    }
    #expect(LifeRefPage("project:test-boat/now") == .evidence)
    #expect(LifeRefPage("area:test-health/evidence") == .evidence)
    #expect(LifeRefPage("ask/qr") == .evidence)
    // Cards the grammar doesn't name open as cards even before the thread holds them.
    #expect(LifeRefPage("fix:signed-out/whatsapp") == .ask)
    #expect(LifeRefPage("move:matter_0123456789ab/step-1") == .ask)
}
