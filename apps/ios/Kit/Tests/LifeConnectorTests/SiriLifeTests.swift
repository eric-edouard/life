@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing

/// Life as Siri reaches it: what it sends, what it says, and when it sends nothing.
struct SiriLifeTests {
    private static let reply = #"{"kind":"reply","entry":7,"text":"Friday at nine.","refs":[]}"#

    private func life(siri isOn: Bool? = true) -> FakeLife {
        let life = FakeLife()
        life.settingsRead = { try Self.settings(isOn) }
        return life
    }

    /// The design's settings, with `phone.siri` as given (nil: a Life that has no such setting).
    private static func settings(_ isOn: Bool?) throws -> String {
        var read = try #require(
            try JSONSerialization.jsonObject(with: Data(designText("read_settings").utf8)) as? [String: Any])
        let all = try #require(read["settings"] as? [[String: Any]])
        var siri = try #require(all.first { $0["key"] as? String == "phone.noPendant" })
        (siri["key"], siri["value"]) = ("phone.siri", isOn ?? false)
        let others = all.filter { $0["key"] as? String != "phone.siri" }
        read["settings"] = isOn == nil ? others : others + [siri]
        return String(decoding: try JSONSerialization.data(withJSONObject: read), as: UTF8.self)
    }

    // MARK: Ask

    @Test("A question goes unchanged, marked as Siri's and under its own key, and Life's answer is spoken")
    func asks() async throws {
        let life = life()
        life.asked = { _ in Self.reply }
        let words = "Quand vient le plombier ?"
        #expect(await SiriLife(api: life).ask(words) { false } == "Friday at nine.")
        #expect(await SiriLife(api: life).ask(words) { false } == "Friday at nine.")
        let sent = life.askedRequests.withLock { $0 }
        #expect(sent == [.siri(words), .siri(words)])
        let object = try #require(
            try JSONSerialization.jsonObject(with: JSONEncoder().encode(sent[0])) as? [String: AnyHashable])
        #expect(object == ["siri": true, "words": words])
        #expect(Set(life.askedKeys.withLock { $0.compactMap(\.self) }).count == 2)
    }

    @Test("An answer the Pendant would record stays in Life")
    func keepsAHeardAnswer() async {
        let life = life()
        life.asked = { _ in Self.reply }
        #expect(await SiriLife(api: life).ask("When?") { true } == SiriLife.answeredInLife)
    }

    @Test("An ask taken into the turn already running is answered there, in Life")
    func steeredStaysInLife() async {
        let life = life()
        life.asked = { _ in #"{"kind":"reply","entry":8,"text":"","refs":[]}"# }
        #expect(await SiriLife(api: life).ask("And Friday?") { false } == SiriLife.answeredInLife)
    }

    @Test("Life's reason is said as it is, and so is why it can't be reached")
    func saysWhyNot() async {
        let life = life()
        life.asked = { _ in #"{"kind":"error","what":"Siri is off in Life’s settings."}"# }
        #expect(
            await SiriLife(api: life).ask("When?") { false } == "Siri is off in Life’s settings.")
        life.asked = { _ in throw MCPError.unreachable }
        #expect(await SiriLife(api: life).ask("When?") { false } == MCPError.unreachable.reason)
    }

    @Test("Only a missing pairing says to open Life, and nothing is asked of him or sent")
    func namesTheMissingPairing() async throws {
        let unpaired = "\(MCPError.notPaired.reason) Open Life to pair it."
        for (failure, said) in [
            (MCPError.notPaired, unpaired), (MCPError.unknownPhone, MCPError.unknownPhone.reason),
            (MCPError.offline, MCPError.offline.reason), (MCPError.unreachable, MCPError.unreachable.reason),
        ] {
            let life = life()
            life.asked = { _ in throw failure }
            life.settingsRead = { throw failure }
            #expect(await SiriLife(api: life).ask("When?") { false } == said)
            #expect(life.askedRequests.withLock { $0.count } == 1)
            #expect(
                try await SiriLife(api: life).remember("A thing") { _ in Issue.record("Asked with no way to Life.") }
                    == said)
            #expect(life.told.withLock { $0 }.isEmpty)
        }
    }

    @Test("Past the wait, or with the line dropped, Life is still on it", .timeLimit(.minutes(1)))
    func stopsWaiting() async {
        let life = life()
        life.asked = { _ in
            try await Task.sleep(for: .seconds(600))
            return Self.reply
        }
        #expect(await SiriLife(api: life, wait: .milliseconds(20)).ask("When?") { false } == SiriLife.stillOnIt)
        life.asked = { _ in throw MCPError.streamDropped }
        #expect(await SiriLife(api: life).ask("When?") { false } == SiriLife.stillOnIt)
        #expect(SiriLife.wait == .seconds(20))
    }

    // MARK: Tell

    @Test("What he confirmed is what goes")
    func tells() async throws {
        let life = life()
        let shown = Mutex<[String]>([])
        let confirm: @Sendable (String) -> Void = { words in shown.withLock { $0.append(words) } }
        life.toldAnswer = { try answer("save_owner_words_to_memory") }
        #expect(
            try await SiriLife(api: life).remember(" The boiler code is under the sink ", confirm: confirm)
                == "Life will remember it.")
        life.toldAnswer = { try answer("change_todo_item_added") }
        #expect(try await SiriLife(api: life).remind(ferns(), confirm: confirm) == "Added to your list.")
        #expect(
            shown.withLock { $0 } == ["The boiler code is under the sink", "Water the ferns, Fri 18 Dec"])
        #expect(life.told.withLock { $0 } == ["The boiler code is under the sink"])
        #expect(
            life.added.withLock { $0 } == [
                TodoItemAdded(title: "Water the ferns", due: "2026-12-18", said: "Water the ferns, Fri 18 Dec")
            ])
    }

    @Test("An open to-do with that title is left alone, and he is told")
    func tellsADuplicate() async throws {
        let life = life()
        life.toldAnswer = { try answer("change_todo_item_duplicate") }
        #expect(
            try await SiriLife(api: life).remind(ferns(), confirm: yes)
                == "“Water the ferns” is already on your list. Life changed nothing.")
    }

    @Test("Declined, nothing goes")
    func declined() async throws {
        let life = life()
        await #expect(throws: CancellationError.self) {
            try await SiriLife(api: life).remember("A thing") { _ in throw CancellationError() }
        }
        await #expect(throws: CancellationError.self) {
            try await SiriLife(api: life).remind(ferns()) { _ in throw CancellationError() }
        }
        #expect(life.told.withLock { $0 }.isEmpty && life.added.withLock { $0 }.isEmpty)
    }

    @Test("Off, unknown to the Mac or out of reach, nothing is asked of him and nothing goes")
    func offTellsNothing() async throws {
        let off = life(siri: false)
        let unknown = life(siri: nil)
        let away = life()
        away.settingsRead = { throw MCPError.unreachable }
        for (life, why) in [
            (off, SiriLife.off), (unknown, SiriLife.off), (away, MCPError.unreachable.reason),
        ] {
            #expect(
                try await SiriLife(api: life).remember("A thing") { _ in Issue.record("Asked while off.") } == why)
            #expect(life.told.withLock { $0 }.isEmpty)
            #expect(await SiriLife(api: life).people().isEmpty)
        }
    }

    @Test("Turned off while he was confirming, nothing goes")
    func offMeanwhile() async throws {
        let life = life()
        let isOn = Mutex(true)
        life.settingsRead = { try Self.settings(isOn.withLock { $0 }) }
        let said = try await SiriLife(api: life).remember("A thing") { _ in isOn.withLock { $0 = false } }
        #expect(said == SiriLife.off)
        #expect(life.told.withLock { $0 }.isEmpty)
    }

    @Test("A write that may have run is never called done, nor sent again")
    func unsure() async throws {
        let life = life()
        life.toldAnswer = { throw MCPError.timedOut }
        #expect(try await SiriLife(api: life).remember("A thing", confirm: yes) == SiriLife.unsure)
        #expect(life.told.withLock { $0 }.count == 1)
        life.toldAnswer = { "not Life's reply" }
        #expect(try await SiriLife(api: life).remind(ferns(), confirm: yes) == SiriLife.unsure)
        life.toldAnswer = { throw MCPError.refused("To-do list is off.") }
        #expect(try await SiriLife(api: life).remind(ferns(), confirm: yes) == "To-do list is off.")
    }

    // MARK: People

    @Test("Only people marked Close or Regular, at most 100, in Life's order")
    func listsPeople() throws {
        func row(_ name: String, _ level: String?, kind: String = "person", ref: String? = nil) throws -> PersonRow {
            var fields = ["ref": ref ?? "person:\(name)", "name": name, "kind": kind]
            fields["level"] = level
            return try JSONDecoder().decode(PersonRow.self, from: JSONEncoder().encode(fields))
        }
        let rows = [
            try row("ana", "inner"), try row("bakery", "inner", kind: "organization"), try row("bo", "regular"),
            try row("cy", "acquaintance"), try row("di", "faded"), try row("ed", nil),
            try row("me", "inner", ref: "person:me"), try row("flo", "inner"),
        ]
        #expect(SiriLife.shown(of: rows).map(\.party.name) == ["ana", "bo", "flo"])
        let many = try (0..<120).map { try row("p\($0)", "regular") }
        #expect(SiriLife.shown(of: many).map(\.party.name) == (0..<100).map { "p\($0)" })
    }

    @Test("Siri's list is names alone; only the one person he asks to see comes with how close and when")
    func namesTheList() async throws {
        let life = life()
        life.peopleRead = {
            #"{"people":[{"ref":"person:ana","name":"Ana","kind":"person","level":"inner"},"#
                + #"{"ref":"person:bo","name":"Bo","kind":"person","level":"faded"}]}"#
        }
        let siri = SiriLife(api: life)
        #expect(await siri.people().map(\.party.name) == ["Ana"])
        #expect(await siri.people().allSatisfy { $0.standing == nil })
        #expect(await siri.person("person:ana")?.standing == "Close")
        #expect(await siri.person("person:bo") == nil)
        life.settingsRead = { try Self.settings(false) }
        #expect(await siri.person("person:ana") == nil)
    }

    // MARK: The reminder

    @Test("A day, or a day and a time, as he would write them; none is fine")
    func writesTheDay() throws {
        let timed = try reminder("The plan", DateComponents(year: 2026, month: 12, day: 18, hour: 9))
        #expect(timed.due == "2026-12-18 09:00")
        #expect(timed.line.hasPrefix("The plan, Fri 18 Dec, 09:00"))
        let undated = try reminder(" The plan ", nil)
        #expect((undated.due, undated.line) == (nil, "The plan"))
    }

    @Test(
        "A day that doesn't exist or is only half given is refused",
        arguments: [
            DateComponents(year: 2026, month: 2, day: 30), DateComponents(hour: 9),
            DateComponents(year: 2026, month: 12, day: 18, hour: 25),
        ])
    func refusesADay(_ due: DateComponents) {
        #expect(throws: SiriReminder.Refusal.day) { try reminder("The plan", due) }
    }

    @Test("A title Life would refuse never reaches it", arguments: ["", "  ab ", String(repeating: "x", count: 201)])
    func refusesATitle(_ title: String) {
        #expect(throws: SiriReminder.Refusal.title) { try reminder(title, nil) }
    }
}

/// His yes.
private let yes: @Sendable (String) -> Void = { _ in /* Nothing to check. */ }

/// Life's own text for a write (a server test writes it).
private func answer(_ name: String) throws -> String {
    try JSONDecoder().decode(String.self, from: Data(wireText("life/\(name).json").utf8))
}

private func reminder(_ title: String, _ due: DateComponents?) throws -> SiriReminder {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "Asia/Bangkok"))
    return try SiriReminder(title: title, due: due, calendar: calendar, locale: Locale(identifier: "en_GB"))
}

private func ferns() throws -> SiriReminder {
    try reminder("Water the ferns", DateComponents(year: 2026, month: 12, day: 18))
}
