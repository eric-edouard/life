import LifeWire
import Testing

@Test func hiddenSourcesReadAndChange() {
    #expect(HiddenSources.of(nil) == [])
    #expect(HiddenSources.of(.list([.string("whatsapp"), .number(1)])) == ["whatsapp"])
    let hidden = SettingValue.null.with(.string("gmail"), isIn: true).with(.string("whatsapp"), isIn: true)
    #expect(hidden == .list([.string("gmail"), .string("whatsapp")]))
    #expect(hidden.with(.string("gmail"), isIn: false) == .list([.string("whatsapp")]))
    #expect(hidden.with(.string("gmail"), isIn: true).items.count == 2, "one already there is not added twice")
}

@Test func aRecordChangesOnePartAlone() {
    let held = SettingValue.null.with(part: "a", .string("one")).with(part: "b", .string("two"))
    #expect(held.with(part: "a", nil) == .record(["b": .string("two")]))
}

@Test func whatHeHidesElsewhereIsSeenInTheNextSettingsRead() throws {
    func view(_ people: String = "", _ matters: String = "") throws -> SettingsView {
        try .parsed(
            #"{"sections":[],"settings":[],"hiddenInLife":{"people":[\#(people)],"affectedMatters":[\#(matters)]}}"#)
    }
    let ana = #"{"ref":"person:ana","name":"Ana","waitingCount":0}"#
    #expect(try view(ana).hidesMore(than: view()))
    #expect(try view("", #""matter_1""#).hidesMore(than: view()))
    #expect(try !view().hidesMore(than: view(ana)), "shown again hides nothing more")
    #expect(try !view(ana).hidesMore(than: view(ana)))
}
