import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import LifeSettingsCore
import LifeSettingsUI
import LifeWire
import Observation
import SwiftUI

/// What the window says around this Mac alone: setup's last page, or that there is nothing to draw yet.
struct OverviewNotice: Equatable {
    let title, detail: String
    let button: String?

    static let connected = Self(
        title: "You’re connected", detail: "Life is running on this Mac. Go on with your iPhone.",
        button: "Show Life")
    static let pairLater = Self(
        title: "Almost ready", detail: "Life is running on this Mac, and your iPhone isn’t paired yet.",
        button: "Show Life")
    static let starting = Self(title: "Starting Life…", detail: "This can take a minute.", button: nil)

    static func ended(_ closing: Setup.ClosingState) -> Self { closing == .connected ? .connected : .pairLater }
    static func notAnswering(_ why: String?) -> Self {
        Self(title: "Life isn’t answering", detail: why ?? "It may still be starting.", button: "Try again")
    }
}

/// Each source's import, kept while Life runs: one goes on with the window closed, and the next window says how it ended.
@MainActor @Observable
final class OverviewImports {
    /// Where one source's import is.
    enum State: Equatable {
        case choosing(why: String?)
        case checking
        case found(ImportPreview.Found, file: URL)
        case reading(ImportPreview.Found)
    }

    /// Why an import stopped, or what one that worked left out.
    struct End {
        let words: String
        let isProblem: Bool
    }

    fileprivate(set) var states: [String: State] = [:]
    /// By node, until he has seen it and left.
    fileprivate(set) var ends: [String: End] = [:]
    /// The source whose import panel is open.
    fileprivate(set) var open: String?
}

/// Bridges `OverviewHost`'s local settings endpoints into `LifeSettingsUI.SettingsTransport`.
struct MacSettingsTransport: SettingsTransport {
    private let read: @MainActor @Sendable () async -> Result<SettingsView, HelperReadFailure>
    private let write: @MainActor @Sendable ([SettingChangeRequest.Change], Bool) async -> String?

    init(
        read: @escaping @MainActor @Sendable () async -> Result<SettingsView, HelperReadFailure>,
        write: @escaping @MainActor @Sendable ([SettingChangeRequest.Change], Bool) async -> String?
    ) {
        self.read = read
        self.write = write
    }

    func readSettings() async -> Result<SettingsView, SettingsReadError> {
        switch await read() {
        case .success(let view):
            return .success(view)
        case .failure(.unreachable):
            return .failure(.unreachable(HelperReadFailure.unreachable.reason))
        case .failure(let failure):
            return .failure(.failed(failure.reason))
        }
    }

    func changeSettings(_ changes: [SettingChangeRequest.Change], confirmed: Bool) async -> String? {
        await write(changes, confirmed)
    }
}

/// The overview's state: what the host last answered, what moves, what he opened, and what each button started.
@MainActor @Observable
final class OverviewModel {
    /// Which top-level surface the window is showing.
    enum Mode: Equatable {
        case overview
        case activity
        case settings

        var telemetrySurface: String {
            switch self {
            case .overview: "other"
            case .activity: "activity"
            case .settings: "settings"
            }
        }
    }

    /// What a choice asks before it is pressed.
    struct Asking {
        let node: OverviewState.Node
        let does: OverviewState.Action
        let confirm: OverviewState.Control.Confirm
    }

    private static let readEvery: Duration = .seconds(5)
    /// Reads in a row that fail before the window says so: a gateway restarting is not news, and one that has never
    /// answered may still be upgrading the memory.
    private static let failuresShown = 4
    private static let failuresShownAtStart = 12

    let supervisor: Supervisor
    let imports: OverviewImports
    let settingsStore: SettingsStore
    private let host: OverviewHost
    /// Setup's own way to add a source, sign in to Google and restart the bridges; no page of it is shown.
    private let setup: Setup

    private(set) var state: OverviewState?
    private(set) var arrivals: [Arrival] = []
    /// What is under way, by node.
    private(set) var busy: [String: String] = [:]
    /// The choice being saved, by node: shown as the present one until the host answers with it.
    private(set) var chosen: [String: OverviewState.Action] = [:]
    /// A choice that asks first, waiting for his answer: nothing runs before it.
    private(set) var asking: Asking?
    /// Why his last press did not work, on its node.
    private(set) var pressProblem: (node: String, words: String)?
    /// Today on this Mac's screen, while he is one level under "Remember the screen".
    private(set) var screen: ScreenTodayStore?
    /// The source whose import panel is open.
    var importing: String? { imports.open }
    var selected: String? {
        didSet {
            guard selected != oldValue else { return }
            imports.open = nil
            screen = nil
            pressProblem = nil
            asking = nil
            if let oldValue { imports.ends[oldValue] = nil }
        }
    }
    var mode: Mode = .overview {
        didSet {
            guard mode != oldValue else { return }
            if mode != .overview { closePanel() }
            if mode == .settings {
                Task { await settingsStore.load() }
            }
            UsageReporter.shared.enterSurface(mode.telemetrySurface)
        }
    }

    var showsActivity: Bool {
        get { mode == .activity }
        set { mode = newValue ? .activity : (mode == .activity ? .overview : mode) }
    }

    var showsSettings: Bool {
        get { mode == .settings }
        set { mode = newValue ? .settings : (mode == .settings ? .overview : mode) }
    }
    /// Setup's last page, until he opens the map from it.
    private(set) var end: OverviewNotice?

    var layer = ActivityPage.Layer.all { didSet { if layer != oldValue { reloadActivity() } } }
    private(set) var lines: [ActivityPage.Line] = []
    private(set) var isReadingActivity = false
    private(set) var hasActivityFailed = false
    private var cursor: String?
    private var hasReadActivity = false
    private var activityRead = 0

    private var failedReads = 0
    private var overviewRead = 0
    /// Whether the last answer is recent enough to tell what arrived since.
    private var isFollowing = false
    private var polling: Task<Void, Never>?

    init(
        supervisor: Supervisor, host: OverviewHost, setup: Setup, imports: OverviewImports, end: OverviewNotice? = nil
    ) {
        self.supervisor = supervisor
        self.imports = imports
        self.settingsStore = SettingsStore(
            transport: MacSettingsTransport(read: host.settings, write: host.changeSettings)
        )
        // A window closed on this panel leaves it open.
        imports.open = nil
        self.host = host
        self.setup = setup
        self.end = end
    }

    /// What stands in the map's place; nil once there is a map.
    var notice: OverviewNotice? {
        if let end { return end }
        // A command that stopped only matters here while it is why there is no answer.
        let why = state == nil ? supervisor.failures.first { $0.id == "app" || isCommand($0.id) }?.reason : nil
        let isLost = failedReads >= (state == nil ? Self.failuresShownAtStart : Self.failuresShown)
        if why != nil || isLost { return .notAnswering(why) }
        return state == nil ? .starting : nil
    }

    private func isCommand(_ id: String) -> Bool {
        supervisor.info?.supervised.contains { $0.joined(separator: " ") == id } == true
    }

    /// The notice's one button: the map out of setup's last page, or another try.
    func pressNotice() {
        if end != nil {
            end = nil
            return
        }
        Task {
            for failure in supervisor.failures where failure.canRetry { await supervisor.retry(failure.id) }
            failedReads = 0
            await read()
        }
    }

    // MARK: - Reading

    /// The window can be seen: a read now and every 5 seconds.
    func start() {
        guard polling == nil else { return }
        isFollowing = false
        polling = Task { [weak self, sleep = host.sleep] in
            while !Task.isCancelled {
                await self?.read()
                await self?.screen?.read()
                if self?.showsActivity == true { await self?.readNewActivity() }
                do { try await sleep(Self.readEvery) } catch { return }
            }
        }
    }

    /// Nobody can see it: nothing is read.
    func stop() {
        polling?.cancel()
        polling = nil
    }

    func read() async {
        overviewRead += 1
        let mine = overviewRead
        let answer = await host.overview()
        guard mine == overviewRead else { return }
        switch answer {
        case .success(let fresh):
            failedReads = 0
            if isFollowing, let state { follow(from: state, to: fresh) }
            isFollowing = true
            // Reduce Motion: the mark takes its place without travelling there.
            let still = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
            withAnimation(still ? nil : .smooth(duration: 0.4)) {
                state = withWebAddress(fresh)
                if fresh.node(selected) == nil { selected = nil }
            }
        case .failure:
            failedReads += 1
        }
    }

    /// Where an assistant adds Life, on Phone, while the host's answer leaves it out.
    private func withWebAddress(_ answer: OverviewState) -> OverviewState {
        guard let address = supervisor.info?.connectorAddress,
            let phone = answer.life.firstIndex(where: { $0.id == "phone-app" }),
            !answer.life[phone].facts.contains(where: \.isAddress)
        else { return answer }
        var whole = answer
        whole.life[phone].facts.append(.init(label: "Web address", value: address))
        return whole
    }

    /// A dot for each source whose count grew since the read before.
    private func follow(from old: OverviewState, to new: OverviewState) {
        let grew = new.sources.filter { source in
            guard let before = old.sources.first(where: { $0.id == source.id }) else { return false }
            return source.arrived > before.arrived
        }
        guard !grew.isEmpty else { return }
        let moving = grew.map { Arrival(source: $0.id) }
        arrivals += moving
        Task { [weak self, sleep = host.sleep] in
            do { try await sleep(.seconds(Arrival.duration)) } catch { HelperRead.log(error) }
            self?.arrivals.removeAll { arrival in moving.contains { $0.id == arrival.id } }
        }
    }

    // MARK: - Activity

    private func reloadActivity() {
        lines = []
        cursor = nil
        hasReadActivity = false
        isReadingActivity = false
        readMoreActivity()
    }

    /// The next lines, as he reaches the end of the ones shown.
    func readMoreActivity() {
        guard !isReadingActivity, !hasReadActivity || cursor != nil else { return }
        isReadingActivity = true
        hasActivityFailed = false
        activityRead += 1
        let mine = activityRead
        Task {
            let answer = await host.activity(layer, cursor)
            guard mine == activityRead else { return }
            isReadingActivity = false
            switch answer {
            case .success(let page):
                hasReadActivity = true
                cursor = page.cursor
                lines += page.lines.filter { line in !lines.contains { $0.id == line.id } }
            case .failure: hasActivityFailed = true
            }
        }
    }

    /// What happened since: the newest page again, over what is shown.
    private func readNewActivity() async {
        guard hasReadActivity, !isReadingActivity else { return }
        let mine = activityRead
        guard case .success(let page) = await host.activity(layer, nil), mine == activityRead else { return }
        let known = Set(lines.map(\.id))
        if let first = page.lines.firstIndex(where: { known.contains($0.id) }) {
            let shared = page.lines[first...]
            lines = page.lines[..<first] + lines.map { line in shared.first { $0.id == line.id } ?? line }
        } else {
            // Too much happened to join the two: the newest page starts the list again.
            lines = page.lines
            cursor = page.cursor
        }
    }

    /// The words behind one line, those deleted since left out; nil when one could not be read.
    func words(of units: [String]) async -> [ActivityText]? {
        var texts: [ActivityText] = []
        for unit in units {
            guard case .success(let text) = await host.words(unit, nil) else { return nil }
            if let text { texts.append(text) }
        }
        return texts
    }

    /// A conversation and its next part; nil when that could not be read.
    func readOn(_ text: ActivityText) async -> ActivityText? {
        guard let from = text.more, case .success(let next?) = await host.words(text.id, from) else { return nil }
        return text.followed(by: next)
    }

    // MARK: - Buttons

    /// A node's one button does its real thing.
    func press(_ action: OverviewState.Action, on node: OverviewState.Node) {
        pressProblem = nil
        imports.ends[node.id] = nil
        switch action {
        case .activity(let one):
            selected = nil
            showsActivity = true
            layer = one
        case .page(let page): host.showSetup(page)
        case .olderChats: host.showSetup(SetupStep.messaging.rawValue)
        case .permission(.fullDiskAccess): openFullDiskAccess()
        case .permission(.screenRecording):
            work(on: node, "Asking macOS…") { model in
                Self.whyRefused(
                    await model.host.run(["computer-screen", "ask", "screen_recording"]),
                    otherwise: "Life couldn’t ask macOS. Try again.")
            }
        case .choose: save(action, on: node, isConfirmed: false)
        case .importExport(let source):
            selected = node.id
            imports.open = source
        case .continueImport(let source):
            work(on: node, "Importing…") { model in
                model.importEnded(await model.host.run(["import", "--continue", source]), on: node.id)
                return nil
            }
        case .signIn(let service, let account): signIn(to: service, account: account, node: node)
        case .turnOn(let integration):
            work(on: node, "Connecting…") { await $0.setup.turnOn(integration) }
        case .importRecordings: importRecordings(node)
        case .retry(let part): work(on: node, "Starting again…") { await $0.retry(part, of: node.id) }
        }
    }

    /// A control's choice: one that asks first waits for his yes.
    func choose(_ choice: OverviewState.Control.Choice, on node: OverviewState.Node) {
        guard busy[node.id] == nil else { return }
        if let confirm = choice.confirm {
            asking = Asking(node: node, does: choice.does, confirm: confirm)
        } else {
            press(choice.does, on: node)
        }
    }

    /// He said yes to what a choice asked.
    func confirm(_ asked: Asking) {
        asking = nil
        if case .choose = asked.does {
            save(asked.does, on: asked.node, isConfirmed: true)
        } else {
            press(asked.does, on: asked.node)
        }
    }

    func dropQuestion() { asking = nil }

    /// The host saves it by the names it gave; this app knows no setting.
    private func save(_ does: OverviewState.Action, on node: OverviewState.Node, isConfirmed: Bool) {
        guard case .choose(let control, let choice) = does, busy[node.id] == nil else { return }
        pressProblem = nil
        chosen[node.id] = does
        work(on: node, "Saving…") { model in
            let ran = await model.host.run(
                ["settings", "choose", control, choice] + (isConfirmed ? ["--confirmed"] : []))
            let why = Self.whyRefused(ran, otherwise: "Life couldn’t save this. Try again.")
            // What is saved now stands on the panel before "Saving…" goes.
            if why == nil { await model.read() }
            model.chosen[node.id] = nil
            return why
        }
    }

    /// The helper refuses in words with 2; whatever else stopped it is in the log.
    private static func whyRefused(_ ran: Helper.CommandResult, otherwise: String) -> String? {
        guard ran.code != 0 else { return nil }
        let said = ran.err.split(whereSeparator: \.isNewline).last.map(String.init) ?? ""
        guard ran.code == 2, !said.isEmpty else {
            HelperRead.log(HelperReadFailure.exited)
            return otherwise
        }
        return said.hasPrefix("Not done: ") ? String(said.dropFirst("Not done: ".count)) : said
    }

    /// One press under way on its node: its words while it runs, why it did not work, then a fresh read.
    private func work(
        on node: OverviewState.Node, _ words: String, _ act: @escaping @MainActor (OverviewModel) async -> String?
    ) {
        guard busy[node.id] == nil else { return }
        // Pressed at the top, its panel opens: where it says what is under way and what went wrong.
        selected = node.id
        busy[node.id] = words
        Task {
            let why = await act(self)
            busy[node.id] = nil
            pressProblem = why.map { (node.id, $0) }
            await read()
        }
    }

    private func signIn(to service: String, account: String?, node: OverviewState.Node) {
        guard service == "google" else {
            let isServerMissing = supervisor.integrations.first { $0.network == service }?.isHomeserverMissing == true
            host.signIn(service, node.name, isServerMissing) { [weak self] in Task { await self?.read() } }
            return
        }
        // A first account's address is asked for on setup's page.
        guard let account else {
            host.showSetup(SetupStep.sources.rawValue)
            return
        }
        work(on: node, "Connecting…") { model in
            let why = await model.setup.signInToGoogle(account)
            model.host.activate()
            return why?.replacing(" or skip for now", with: "")
        }
    }

    /// macOS's own pane.
    private func openFullDiskAccess() {
        guard let pane = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles") else {
            return
        }
        host.open(pane)
    }

    private func importRecordings(_ node: OverviewState.Node) {
        Task {
            guard let folder = await host.chooseRecordings() else { return }
            work(on: node, "Importing…") { model in
                var code: Int32 = 0
                await model.supervisor.perform(.voiceImport) {
                    code = await model.host.run(["voice", "import", folder.path]).code
                    return code
                }
                return code == 0 ? nil : "Life couldn’t import these recordings."
            }
        }
    }

    /// `part` is the supervisor's own name. A network that stopped answering also needs its bridge started again.
    private func retry(_ part: String, of node: String) async -> String? {
        await supervisor.retry(part)
        guard part == "chat-sync", let bridge = supervisor.integrations.first(where: { $0.network == node }) else {
            return nil
        }
        await setup.restartBridge(bridge)
        return setup.saveWhy
    }

    // MARK: - Today on the screen

    /// One level under a control that has more to show.
    func openScreen() {
        let store = ScreenTodayStore(
            way: .init(
                read: { [host] in
                    let ran = await host.run(["computer-screen", "today"])
                    guard ran.code == 0 else { return nil }
                    do { return try ScreenToday.parsed(ran.out) } catch {
                        HelperRead.log(error)
                        return nil
                    }
                },
                forget: { [host] from, to in
                    // The helper counts back from when it starts, a moment after his tap.
                    let minutes = min(1_440, max(1, (to.timeIntervalSince(from) + 3) / 60))
                    let words = minutes.formatted(
                        .number.precision(.fractionLength(0...2)).grouping(.never)
                            .locale(Locale(identifier: "en_US_POSIX")))
                    return await host.run(["computer-screen", "forget", words]).code == 0
                },
                exclude: { [weak self, host] name, isExcluded in
                    let ran = await host.run(
                        ["settings", "choose", "screen-app:\(name)", isExcluded ? "excluded" : "read"])
                    await self?.read()
                    return Self.whyRefused(ran, otherwise: "Life couldn’t save this. Try again.")
                }))
        screen = store
        Task { await store.read() }
    }

    func closeScreen() { screen = nil }

    // MARK: - Imports

    func importState(_ source: String) -> OverviewImports.State { imports.states[source] ?? .choosing(why: nil) }

    func chooseExport(for source: String) {
        Task {
            guard let file = await host.chooseExport() else { return }
            await check(file, for: source)
        }
    }

    /// The dropped file is the one looked at.
    func drop(_ files: [URL], for source: String) -> Bool {
        guard let file = files.first, importState(source) != .checking else { return false }
        Task { await check(file, for: source) }
        return true
    }

    /// What is in the export, before anything is read.
    private func check(_ file: URL, for source: String) async {
        imports.states[source] = .checking
        let ran = await host.run(["import", file.path, "--dry", "--source", source])
        let preview: ImportPreview
        do { preview = try HelperRead.decode(ImportPreview.self, from: Data(ran.out.utf8)) } catch {
            imports.states[source] = .choosing(why: "Life couldn’t read this file. Try again.")
            return
        }
        switch preview {
        case .refused(let why): imports.states[source] = .choosing(why: why)
        case .found(let found): imports.states[source] = .found(found, file: file)
        }
    }

    /// He chose Import: it goes on whether or not the panel or the window stays open.
    func startImport(for source: String) {
        guard case .found(let found, let file) = importState(source) else { return }
        imports.states[source] = .reading(found)
        let node = selected ?? source
        Task {
            let ran = await host.run(["import", file.path, "--source", source])
            let why = importEnded(ran, on: node)
            imports.states[source] = why.map { .choosing(why: $0) }
            if why == nil, imports.open == source { imports.open = nil }
            await read()
        }
    }

    /// Keeps how it ended for its node; returns why it stopped.
    @discardableResult
    private func importEnded(_ ran: Helper.CommandResult, on node: String) -> String? {
        let why = Self.whyStopped(ran)
        imports.ends[node] =
            why.map { OverviewImports.End(words: $0, isProblem: true) }
            ?? Self.note(of: ran).map { OverviewImports.End(words: $0, isProblem: false) }
        return why
    }

    /// Why his last press, or an import, did not work on this node.
    func problem(on node: OverviewState.Node) -> String? {
        if let pressProblem, pressProblem.node == node.id { return pressProblem.words }
        return imports.ends[node.id].flatMap { $0.isProblem ? $0.words : nil }
    }

    /// What an import that worked left out; what is broken now comes first.
    func note(on node: OverviewState.Node) -> String? {
        guard node.health != .broken else { return nil }
        return imports.ends[node.id].flatMap { $0.isProblem ? nil : $0.words }
    }

    /// `life import` refuses in words with 2; whatever else stopped it is in the log, and its node offers Continue.
    private static func whyStopped(_ ran: Helper.CommandResult) -> String? {
        switch ran.code {
        case 0: return nil
        case 2: return ran.err.trimmingCharacters(in: .whitespacesAndNewlines)
        default:
            HelperRead.log(HelperReadFailure.exited)
            return "The import stopped. Try again."
        }
    }

    /// What an import that went through left out, in its own words.
    private static func note(of ran: Helper.CommandResult) -> String? {
        guard ran.code == 0 else { return nil }
        // The import worked, whatever its answer looks like.
        do { return try HelperRead.decode(ImportResult.self, from: Data(ran.out.utf8)).note } catch { return nil }
    }

    func closePanel() {
        selected = nil
        imports.open = nil
    }
}
