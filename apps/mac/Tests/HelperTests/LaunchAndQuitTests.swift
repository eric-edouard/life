import AppKit
import LifeAppCore
import LifeAppWire
import MacRecovery
import Testing
@testable import LifeApp

/// Who opened Life and who ends it, on made-up Apple events: nothing here launches or quits an app.
@MainActor
@Suite("Launch and quit", .serialized)
internal struct LaunchAndQuitTests {
    private func event(_ id: AEEventID, prop: OSType? = nil) -> NSAppleEventDescriptor {
        let event = NSAppleEventDescriptor(
            eventClass: kCoreEventClass, eventID: id, targetDescriptor: nil,
            returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
        if let prop { event.setParam(NSAppleEventDescriptor(enumCode: prop), forKeyword: keyAEPropData) }
        return event
    }

    private func origin(_ event: NSAppleEventDescriptor?, _ arguments: [String] = [], updated: Date? = nil)
        -> LaunchOrigin
    {
        LaunchOrigin.of(event, arguments: ["Life"] + arguments, updated: updated)
    }

    @Test("launch-person: Finder, the Dock, Spotlight, Quit & Reopen and a move he agreed to open the window")
    internal func aPersonOpensTheWindow() {
        #expect(origin(event(kAEOpenApplication)) == .person)
        #expect(origin(event(kAEOpenApplication), [LaunchArgument.relaunched]) == .person)
        // An update that never came back does not swallow his own launch an hour later.
        #expect(origin(event(kAEOpenApplication), updated: Date(timeIntervalSinceNow: -3_600)) == .person)
    }

    @Test("launch-machine: login, a release swapped in, a recovery and an update never open a window")
    internal func aMachineOpensNothing() {
        #expect(origin(event(kAEOpenApplication, prop: keyAELaunchedAsLogInItem)) == .machine)
        #expect(origin(event(kAEOpenApplication), [LaunchArgument.byMachine]) == .machine)
        for isOpen in [false, true] {
            let words = LaunchArgument.byMachine(reopensWindow: isOpen)
            #expect(origin(event(kAEOpenApplication), words) == .machine && LaunchArgument.use(of: words) == .start)
            #expect(words.contains(LaunchArgument.reopensWindow) == isOpen)
        }
        #expect(origin(event(kAEOpenApplication), updated: Date(timeIntervalSinceNow: -20)) == .machine)
    }

    @Test(
        "launch-words-start: no argument, Life's own words, and what macOS or Xcode passes start Life",
        arguments: [
            [], [LaunchArgument.byMachine], [LaunchArgument.relaunched], ["-psn_0_12345"],
            ["-NSDocumentRevisionsDebugMode", "YES"], ["-NSTreatUnknownArgumentsAsOpen", "NO"],
            ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR"], ["-ApplePersistenceIgnoreState", "YES"],
            ["-ApplePersistence", "NO", LaunchArgument.byMachine], ["-unheard-of"], ["--"], ["a word"],
        ])
    internal func whatStartsLife(arguments: [String]) {
        #expect(LaunchArgument.use(of: arguments) == .start)
    }

    @Test("launch-words-refused: a `--` word Life doesn't know never starts it, beside a known one too")
    internal func whatNeverStartsLife() {
        #expect(LaunchArgument.use(of: ["--help"]) == .refuse("--help"))
        #expect(LaunchArgument.use(of: [LaunchArgument.byMachine, "--by-machines"]) == .refuse("--by-machines"))
        #expect(LaunchArgument.use(of: ["-NSQuitAlwaysKeepsWindows", "NO", "--dry-run"]) == .refuse("--dry-run"))
    }

    @Test("launch-version: asking the version only prints it")
    internal func versionNeverStartsLife() {
        #expect(LaunchArgument.use(of: ["--version"]) == .version)
        #expect(LaunchArgument.use(of: [LaunchArgument.byMachine, "--version"]) == .version)
    }

    @Test("launch-locked: the menu offers nothing of Life, an update check included, until this is the one Life")
    internal func theMenuStartsLocked() {
        #expect(!StorageState().isOpen)
        let previous = StorageState.shared.isOpen
        defer { StorageState.shared.isOpen = previous }
        StorageState.shared.isOpen = false
        let delegate = AppDelegate()
        #expect(!StorageState.shared.isOpen)
        #expect(!delegate.shouldLiftNeverSleep)
    }

    @Test("launch-link: a setup link opens its own page, not the map")
    internal func aLinkOpensItsPage() {
        #expect(origin(nil) == .link)
        #expect(origin(event(kAEOpenDocuments)) == .link)
    }

    @Test("launch-native-window-policy: returning from Settings keeps Life regular so Quit & Reopen stays in front")
    internal func nativeWindowAtLaunchPolicy() {
        #expect(
            AppDelegate.showsNativeWindowAtLaunch(
                origin: .person, role: .host, hasLinks: false, isReturningFromSettings: true, needsSetup: false))
        #expect(
            AppDelegate.showsNativeWindowAtLaunch(
                origin: .person, role: .host, hasLinks: false, isReturningFromSettings: false, needsSetup: true))
        #expect(
            !AppDelegate.showsNativeWindowAtLaunch(
                origin: .person, role: .host, hasLinks: false, isReturningFromSettings: false, needsSetup: false))
        #expect(
            !AppDelegate.showsNativeWindowAtLaunch(
                origin: .machine, role: .host, hasLinks: false, isReturningFromSettings: true, needsSetup: true))
        #expect(
            !AppDelegate.showsNativeWindowAtLaunch(
                origin: .person, role: .host, hasLinks: true, isReturningFromSettings: true, needsSetup: true))
        #expect(
            !AppDelegate.showsNativeWindowAtLaunch(
                origin: .person, role: .helper, hasLinks: false, isReturningFromSettings: true, needsSetup: true))
    }

    @Test("launch-update-mark: an update's mark is read once")
    internal func theMarkIsReadOnce() throws {
        let suite = "test.launch.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        #expect(LaunchOrigin.takeUpdate(in: defaults) == nil)
        LaunchOrigin.markUpdate(in: defaults)
        #expect(LaunchOrigin.takeUpdate(in: defaults) != nil)
        #expect(LaunchOrigin.takeUpdate(in: defaults) == nil)
        LaunchOrigin.markUpdate(in: defaults)
        LaunchOrigin.forgetUpdate(in: defaults)
        #expect(LaunchOrigin.takeUpdate(in: defaults) == nil)
        LaunchOrigin.markUpdate(in: defaults, hadWindow: true)
        #expect(LaunchOrigin.takeUpdate(in: defaults)?.hadWindow == true)
        LaunchOrigin.markUpdate(in: defaults)
        #expect(LaunchOrigin.takeUpdate(in: defaults)?.hadWindow == false)
        // An install that never happened opens nothing at the next login.
        LaunchOrigin.markUpdate(in: defaults, now: Date(timeIntervalSinceNow: -3600), hadWindow: true)
        #expect(LaunchOrigin.takeUpdate(in: defaults) == nil)
    }

    @Test("setup-unfinished: never started or its last page never reached; a phone left for later is not unfinished")
    internal func setupIsUnfinishedUntilItsEnd() throws {
        let suite = "test.needs-setup.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let unpaired = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        #expect(Setup.needsSetup(try RenderedSetupHarness.makeInfo(started: false, paired: false), in: defaults))
        #expect(Setup.needsSetup(unpaired, in: defaults))
        // Set up before the map existed: paired says it.
        #expect(!Setup.needsSetup(try RenderedSetupHarness.makeInfo(started: true, paired: true), in: defaults))

        let supervisor = RenderedSetupHarness.makeSupervisor(info: unpaired, integrations: [])
        let setup = Setup(
            supervisor: supervisor, step: .pair,
            host: RenderedSetupHarness.makeHost(defaults: defaults) { _, _ in (0, "{}", "") })
        var ends: [Setup.ClosingState?] = []
        setup.onEnd = { ends.append($0) }
        setup.pairLater()
        #expect(ends == [.pairLater])
        #expect(!Setup.needsSetup(unpaired, in: defaults))
        // Its place is kept: pairing goes on from there.
        #expect(defaults.string(forKey: Setup.keptStep) == "pair")
    }

    // MARK: - Quitting

    @MainActor private final class Record {
        var steps: [String] = []
        lazy var quitting = Quitting(
            stop: { self.steps.append("stop") }, lift: { self.steps.append("lift") },
            terminate: { self.steps.append("terminate") })
    }

    private let dock = "com.apple.dock"

    @Test("quit-owner: his quit stops Life, lifts Never sleep, then ends, once")
    internal func hisQuitLiftsNeverSleep() async {
        let record = Record()
        record.quitting.quit()
        record.quitting.quit()
        await FakeOverview.eventually("it ends") { record.steps.last == "terminate" }
        #expect(record.steps == ["stop", "lift", "terminate"])
        // The quit it asked for itself goes through.
        #expect(record.quitting.reply(to: nil) == .terminateNow)
        #expect(record.steps.count == 3)
    }

    @Test("quit-dock: the Dock's Quit is his too")
    internal func theDockIsHis() async {
        let record = Record()
        let dock = dock
        #expect(
            record.quitting.reply(to: event(kAEQuitApplication), senderOf: { _ in dock }) == .terminateCancel
        )
        await FakeOverview.eventually("it ends") { record.steps == ["stop", "lift", "terminate"] }
    }

    @Test("quit-machine: a script, an update, a logout, a restart or a move ends Life at once and keeps Never sleep")
    internal func othersKeepNeverSleep() async throws {
        let record = Record()
        // `osascript` and Sparkle's installer send a quit from a process that is not the Dock.
        for sender in [nil, "org.sparkle-project.Sparkle.Autoupdate", "com.apple.loginwindow"] {
            #expect(
                record.quitting.reply(to: event(kAEQuitApplication), senderOf: { _ in sender })
                    == .terminateNow)
        }
        // Life ending itself (a move to Applications) has no event.
        #expect(record.quitting.reply(to: nil) == .terminateNow)
        #expect(record.quitting.reply(to: event(kAEQuitApplication)) == .terminateNow)
        try await Task.sleep(for: .milliseconds(30))
        #expect(record.steps.isEmpty)
    }

    @Test("quit-stuck: a helper that never answers does not keep Life open")
    internal func aStuckLiftStillEnds() async {
        var ended = 0
        let quitting = Quitting(
            stop: {
                // nothing runs
            },
            lift: { try? await Task.sleep(for: .seconds(60)) }, terminate: { ended += 1 }, limit: .milliseconds(20))
        quitting.quit()
        await FakeOverview.eventually("it ends") { ended == 1 }
        try? await Task.sleep(for: .milliseconds(30))
        #expect(ended == 1)
    }

    @Test("quit-question: Return closes the window, and only Quit Life quits")
    internal func theQuestionClosesByDefault() {
        #expect(Quitting.choice(.alertFirstButtonReturn) == .close)
        #expect(Quitting.choice(.alertSecondButtonReturn) == .quit)
        #expect(Quitting.choice(.alertThirdButtonReturn) == .cancel)
        #expect(Quitting.choice(.cancel) == .cancel)
        #expect(Quitting.choice(.stop) == .cancel)
    }
}
