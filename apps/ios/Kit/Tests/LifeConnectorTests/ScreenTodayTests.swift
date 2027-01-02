import LifeSettingsMeta
import Foundation
import LifeNavigation
import LifeWire
import Testing
import Wire

@Test func todaysScreenReadsLifesAnswer() throws {
    let today = try ScreenToday.parsed(wireText("life/read_screen_words_today.json"))
    #expect(today.count == today.marks.count && today.marks.first?.title == "Alder cabin, by the lake")
    #expect(today.apps.filter(\.isExcluded).map(\.name) == ["Diary"])
    let newest = try #require(today.marks.first?.at)
    #expect(today.marks(since: today.start(of: .hour, now: newest)).count == 1)
    #expect(today.marks(since: today.start(of: .today, now: newest)).count == today.count)
}

@Test func rememberTheScreenSaysWhatItReadOrTheOneThingItNeeds() throws {
    func line(isOn: Bool = true, _ status: String, _ windows: Int?) throws -> String? {
        try RememberedScreen(screenView(on: isOn ? ["screen.remembersWords"] : [], status), windows: windows).line
    }
    #expect(try line("done", 1240) == "1,240 windows today")
    #expect(try line("done", 1) == "1 window today")
    #expect(try line("done", 0) == "Nothing yet today")
    #expect(try line("done", nil) == nil)
    #expect(try line("needed", 3) == "Needs Screen Recording")
    #expect(try line("waiting", 3) == "Waiting for your computer")
    #expect(try line(isOn: false, "needed", 3) == "Find anything you saw on it")
    let view = try screenView(on: ["screen.remembersWords"], "needed")
    #expect(RememberedScreen(view, windows: 3, system: .windows).line == "Needs text reading")
    #expect(RememberedScreen(view, windows: 3, system: .windows).fix == "Add")
    #expect(RememberedScreen(view, windows: 3, system: .mac).fix == "Allow")
    #expect(FinishStage(.screen, view: view, isOutOfReach: false, system: .windows).title == "Add text reading")
    #expect(FinishStage(.screen, view: view, isOutOfReach: false, system: .mac).title == "Allow Screen Recording")
}

@Test func theScreensWindowIsAboutTheFirstUseThatIsOn() throws {
    func title(_ on: [String]) throws -> String? {
        FinishStage(.screen, view: try screenView(on: on, "needed"), isOutOfReach: false).window?.title
    }
    #expect(try title(["screen.remembersWords", "host.screenOnPhone"]) == "Find anything you saw")
    #expect(try title(["host.screenOnPhone"]) == "Use this computer from your phone")
    #expect(try title([]) == "Find anything you saw")
}

/// A read with these switches on, and where the screen's step stands at the computer.
private func screenView(on: [String], _ status: String) throws -> SettingsView {
    let rows = on.map { #"{"key":"\#($0)","label":"A","section":"host","value":true,"isChanged":true}"# }
    let step = #"{"id":"computer_screen","label":"A","section":"host","status":"\#(status)","canOpen":true}"#
    return try JSONDecoder.json().decode(
        SettingsView.self,
        from: Data(#"{"sections":[],"settings":[\#(rows.joined(separator: ","))],"macSteps":[\#(step)]}"#.utf8))
}
