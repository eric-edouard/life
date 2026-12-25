import LifeReadState
import LifeSettingsCore
import LifeWire
import Testing

/// Life's side of one setting: what it holds, what it was sent, and an answer it can keep waiting or refuse.
@MainActor
private final class Held {
    var value: SettingValue
    var sent: [SettingValue] = []
    var refusals: [String] = []
    private var isHolding = true
    private var answers: [CheckedContinuation<Void, Never>] = []

    init(_ value: SettingValue) { self.value = value }

    func send(_ next: SettingValue) async -> String? {
        sent.append(next)
        if isHolding { await withCheckedContinuation { answers.append($0) } }
        if !refusals.isEmpty { return refusals.removeFirst() }
        value = next
        return nil
    }

    func answerAll() {
        isHolding = false
        for answer in answers { answer.resume() }
        answers = []
    }

    func untilSent() async { while sent.isEmpty { await Task.yield() } }
}

private func words(_ items: String...) -> SettingValue { .list(items.map(SettingValue.string)) }

@MainActor
@Test func quickPicksGoOneAfterTheOtherAndAPassedOneIsNeverReportedAsSaved() async {
    let (saves, life) = (SettingSaves(), Held(.string("a")))
    let first = Task { await saves.pick("level") { await life.send(.string("b")) } }
    await life.untilSent()
    let passed = Task { await saves.pick("level") { await life.send(.string("c")) } }
    await Task.yield()
    let newest = Task { await saves.pick("level") { await life.send(.string("d")) } }
    await Task.yield()
    #expect(await saves.pick("another") { nil } == .saved, "one setting never waits for another")
    #expect(life.sent == [.string("b")])

    life.answerAll()
    #expect(await first.value == .saved)
    #expect(await passed.value == .passed)
    #expect(await newest.value == .saved)
    #expect(life.sent == [.string("b"), .string("d")])
}

@MainActor
private func change(
    _ saves: SettingSaves, _ life: Held, _ item: String, isIn: Bool
) -> Task<SettingSave, Never> {
    Task {
        await saves.change(
            "sources", read: { life.value }, by: { $0.with(.string(item), isIn: isIn) }, send: { await life.send($0) })
    }
}

// regression case: settings-shared-value-lost-update
@MainActor
@Test func twoSourcesTurnedOffQuicklyBothStayOff() async {
    let (saves, life) = (SettingSaves(), Held(words("mail", "notes", "photos")))
    let mail = change(saves, life, "mail", isIn: false)
    await life.untilSent()
    let notes = change(saves, life, "notes", isIn: false)
    let photos = change(saves, life, "photos", isIn: false)
    await Task.yield()
    life.answerAll()
    #expect(await [mail.value, notes.value, photos.value] == [.saved, .saved, .saved], "a change is never passed")
    #expect(life.value == words())
}

@MainActor
@Test func aSourceHiddenAndAnotherShownQuicklyKeepsTheHiding() async {
    let (saves, life) = (SettingSaves(), Held(words("photos")))
    let hide = change(saves, life, "mail", isIn: true)
    await life.untilSent()
    let show = change(saves, life, "photos", isIn: false)
    await Task.yield()
    life.answerAll()
    #expect(await [hide.value, show.value] == [.saved, .saved])
    #expect(life.value == words("mail"))
}

@MainActor
@Test func aChangeAfterARefusedOneBuildsOnWhatLifeReallyHolds() async {
    let (saves, life) = (SettingSaves(), Held(words("mail", "notes")))
    life.refusals = ["Life is busy."]
    let mail = change(saves, life, "mail", isIn: false)
    await life.untilSent()
    let notes = change(saves, life, "notes", isIn: false)
    await Task.yield()
    life.answerAll()
    #expect(await mail.value == .refused("Life is busy."))
    #expect(await notes.value == .saved)
    #expect(life.value == words("mail"), "the refused change is not slipped in with the next")
}

@MainActor
@Test func aChangeOfAValueThatCannotBeReadSendsNothing() async {
    let life = Held(words("mail"))
    let save = await SettingSaves().change(
        "sources", read: { nil }, by: { $0.with(.string("mail"), isIn: false) }, send: { await life.send($0) })
    #expect(save == .refused(SettingSaves.unread))
    #expect(life.sent.isEmpty)
}
