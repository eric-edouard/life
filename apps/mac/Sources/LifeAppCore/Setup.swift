import CoreGraphics
import Foundation
import LifeAppWire
import Observation

/// The setup's whole state: his answers, each flow's lines, what this Mac and the helper say, and the step he is on. The
/// views draw it and nothing else; every action here is one helper command, one settings write or one window.
@MainActor @Observable
public final class Setup {
    /// Where his place is kept, so macOS's "Quit & Reopen" after Full Disk Access comes back to the same step; cleared when
    /// setup ends (`finish`).
    public static let keptStep = "setupStep"

    public let supervisor: Supervisor
    /// Step 10: his Life's web address.
    public let address: WebAddressPicker

    // Step 1: this Mac.
    public internal(set) var mac: Computer?
    // Step 2: him.
    public var name = NSFullUserName()
    public var email = ""
    public var phone = ""
    // Step 3: how Life thinks.
    public var ai: AIPick?
    /// Whether the AI's pick still has to be started: the command `pick` chose, run before its flow's first line and again
    /// by that line's fix, cleared once the command worked.
    public var needsAICommand = false
    // Step 4: his languages, and ElevenLabs' key when it is needed.
    public var langs: Set<String> = []
    public var languageMode: LanguageMode?
    public var modeLanguages: Set<String> = []
    public internal(set) var voiceKeySet = false
    public var isStartingVoice = false
    public var elevenKey = ""
    public var elevenWhy: String?
    public var languageWhy: String?
    public internal(set) var languageReadFailure: HelperReadFailure?
    var languageReadID = 0
    // Step 5: what Life reads.
    public var ticked: Set<String> = []
    public var say: [String] = []
    public var rowWhy: [String: String] = [:]
    public var googleEmail = ""
    public var extraGoogle = ""
    public var askedFullDiskAccess = false
    // Step 7: how far back.
    public internal(set) var far: String?
    /// What the helper said when it refused a settings write: the step that asked shows it.
    public internal(set) var saveWhy: String?
    // Step 8: the copy.
    public internal(set) var folders: [CloudFolder] = []
    public internal(set) var folder: CloudFolder?
    public internal(set) var backupKey: String?
    public internal(set) var backupWhy: String?
    public internal(set) var hasBackup = false
    // Step 9: his phone.
    public internal(set) var qr: CGImage?
    public internal(set) var pairingCode = ""
    public internal(set) var loadingCode = false
    public internal(set) var codeExpired = false
    public internal(set) var pairingWhy: String?
    var codeShown: Task<Void, Never>?
    public internal(set) var paired = false
    public internal(set) var pairedAtEntry = false
    var phoneEntered = false
    // Every flow's lines, by the flow's name ("ai", "voice"): the steps that tick themselves.
    public var flows: [String: Flow] = [:]
    // Step 6: iMessage automation (`imessage-automation`), what is proven and his check.
    public var automation: AutomationCheck = .unread
    // The helper's settings: what step 7 skips on, and the sources step 5 adds to.
    public internal(set) var sources: [String] = []
    var explicit: SetupStep?
    private var current: SetupStep
    private var polling: Task<Void, Never>?

    /// What setup does outside its own state: the helper, his browser, the window, his defaults.
    public let host: SetupHost

    public init(
        supervisor: Supervisor, step: SetupStep? = nil, host: SetupHost,
        gateway: (@MainActor () -> (any WebAddressGateway)?)? = nil,
        pageID: String? = nil
    ) {
        self.supervisor = supervisor
        self.host = host
        explicit = step
        pendingPageID = pageID
        address = WebAddressPicker(supervisor: supervisor, gateway: gateway)
        current =
            step ?? host.defaults.string(forKey: Self.keptStep).flatMap(SetupStep.init(rawValue:)) ?? .computer
        seedLanguages()
    }

    public var catalog: SetupCatalog? { supervisor.info?.setup }
    private var pendingPageID: String?
    private var hasSeededLanguages = false

    private func seedLanguages() {
        guard !hasSeededLanguages, let catalog else { return }
        let code = Locale.current.language.languageCode?.identifier
        if let language = catalog.initialLanguage(for: code) {
            if langs.isEmpty { langs = [language] }
            hasSeededLanguages = true
        }
    }

    public func openPage(_ id: String?) {
        pendingPageID = id
        if id == nil { jump(to: nil) } else { resolvePage() }
    }

    private func resolvePage() {
        guard let catalog else { return }
        if let id = pendingPageID { jump(to: SetupStep.opened(id, catalog)); pendingPageID = nil }
    }

    // MARK: - Reading

    /// The window opened: what this Mac is, the helper's answers, the settings, and a read every 3 seconds after.
    public func start() async {
        if mac == nil {
            switch await host.computer() {
            case .success(let computer): mac = computer; supervisor.report(nil, for: .computer)
            case .failure(let failure): supervisor.report(failure, for: .computer)
            }
        }
        await refresh()
        if email.isEmpty { email = await icloudAddress() }
        await readSettings()
        await readVoiceKey()
        await address.read()
        poll()
    }

    /// The window closed: nothing is read for it any more.
    public func pause() {
        pendingPageID = nil
        explicit = nil
        polling?.cancel()
        polling = nil
        address.stop()
        supervisor.clearSetupFailures()
    }

    /// The helper's own answer and its integrations, then what the steps do with a fresh read.
    public func refresh() async {
        await supervisor.refresh()
        seedLanguages()
        resolvePage()
        if let owner = supervisor.info?.owner {
            if name.trimmed.isEmpty { name = owner.name }
            if email.trimmed.isEmpty, let stored = owner.email { email = stored }
            if phone.trimmed.isEmpty, let stored = owner.phone { phone = stored }
        }
        if step == .sources || step == .messaging { askForFullDiskAccess() }
        watchPhone()
    }

    private func poll() {
        polling?.cancel()
        polling = Task { [weak self, host] in
            while !Task.isCancelled {
                do { try await host.sleep(.seconds(3)) } catch { return }
                guard let self, !Task.isCancelled else { return }
                await self.refresh()
            }
        }
    }

    /// The helper's settings (`life settings`): setup reads `sources` there and writes only through it. Backup is marked
    /// ready only by `life backup check` (its key readable and its repository opening with it), never on the setting alone,
    /// which survives a restore without its key.
    public func readSettings(refreshVoice: Bool = true) async {
        guard let read = await readAnswer(["settings"], as: SetupSettings.self, operation: .settings) else { return }
        let check = await readAnswer(["backup", "check"], as: BackupCheck.self, operation: .backupCheck)
        let ready = check?.ready == true
        let becameReady = ready && !hasBackup
        hasBackup = ready
        sources = read.sources ?? []
        if refreshVoice && becameReady {
            await refreshVoiceConfiguration()
        }
    }

    /// One setting changed through the helper's gate (`life settings set <key> <value> --setup`), which keeps its defaults;
    /// what it said when it refused is kept for the step that asked.
    @discardableResult
    public func writeSetting(_ key: String, _ value: some Encodable) async -> Bool {
        let json: String
        do { json = try HelperRead.json(value) } catch { saveWhy = HelperReadFailure.decode.reason; return false }
        let wrote = await host.run(["settings", "set", key, json, "--setup"])
        await readSettings()
        guard wrote.code == 0 else {
            let said = wrote.err.trimmed
            saveWhy = said.isEmpty ? "Life couldn't save that." : "Life couldn't save that: \(said)"
            return false
        }
        saveWhy = nil
        return true
    }

    /// The one way setup adds sources: on settings read fresh, since the helper writes them too (`life init`, a linked
    /// network). True when it wrote any not there yet; a source's own defaults are the gate's (Photos' first day). A
    /// refused write throws what the helper said, so no caller goes on as if Life reads them.
    public func addSources(_ names: [String]) async throws(SettingRefused) -> Bool {
        guard !names.isEmpty else { return false }
        await readSettings(refreshVoice: false)
        let new = names.filter { !sources.contains($0) }
        guard !new.isEmpty else { return false }
        guard await writeSetting("sources", sources + new) else {
            throw SettingRefused(why: saveWhy ?? "Life couldn't save that.")
        }
        return true
    }

    /// What voice says of itself (`life voice status`): its ElevenLabs key is set when it says so.
    public func readVoiceKey() async {
        guard
            let status: VoiceStatus = await readAnswer(
                ["voice", "status"], as: VoiceStatus.self, operation: .voiceStatus)
        else { return }
        voiceKeySet = status.elevenLabsKey == true
    }

    func readAnswer<T: Decodable>(_ args: [String], as type: T.Type, operation: Supervisor.Operation) async -> T? {
        let answer = await host.run(args)
        switch HelperRead.parse(type, code: answer.code, out: answer.out) {
        case .success(let value): supervisor.report(nil, for: operation); return value
        case .failure(let failure): supervisor.report(failure, for: operation); return nil
        }
    }

    /// The iCloud account's first address (`defaults read MobileMeAccounts Accounts`): what step 2 starts the email with,
    /// nothing on a Mac signed out of iCloud.
    private func icloudAddress() async -> String {
        let out = await host.icloudAccounts()
        let address = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
        return out.firstMatch(of: address).map { String($0.0) } ?? ""
    }

    // MARK: - The steps

    /// The steps whose answer he still has to give, in order: one whose answer is known is skipped.
    public var live: [SetupStep] {
        SetupStep.live(order: catalog.map(SetupStep.ordered) ?? [], explicit: explicit, isKnown: isKnown)
    }

    /// The step shown: the one he reached, or, once its answer is known, the next one still unanswered.
    public var step: SetupStep {
        SetupStep.shown(reached: current, order: catalog.map(SetupStep.ordered) ?? [], live: live)
    }

    /// Whether he has a step to go back to.
    public var canGoBack: Bool {
        // The address comes after pairing: the phone's step has nothing left to do.
        guard step != .address, let at = live.firstIndex(of: step) else { return false }
        return at > 0
    }

    /// The window opened at a step by id (the menu's phone step): Back and the dots follow from there.
    public func jump(to step: SetupStep?) {
        explicit = step
        if let step { keep(step) }
    }

    /// The answer's tap: the next step, kept, so a Quit & Reopen comes back to it.
    public func advance() { move(1) }

    public func back() { move(-1) }

    private func move(_ by: Int) {
        if let next = SetupStep.moved(from: step, by: by, live: live) {
            explicit = nil
            keep(next)
        }
    }

    func keep(_ step: SetupStep) {
        if step == .messaging { askedFullDiskAccess = false }
        current = step
        host.defaults.set(step.rawValue, forKey: Self.keptStep)
    }

    /// Which answers make a step unnecessary: the AI's only once it works, so a broken one keeps its step.
    private func isKnown(_ step: SetupStep) -> Bool {
        switch step {
        case .you: return supervisor.info?.started == true
        case .ai: return supervisor.info?.started == true && ai == nil && aiIntegration?.state == .working
        case .far: return aiIntegration?.howFarBack?.picked != nil
        case .backup: return hasBackup && backupKey == nil
        case .address: return address.shown == nil
        case .computer, .langs, .sources, .messaging, .phone: return false
        }
    }

    /// The AI's integration: what "How far back" prices, and where DeepSeek's first word shows.
    public var aiIntegration: Integration? { supervisor.integrations.first { $0.id == "ai" } }

    // MARK: - Flows

    /// Runs a flow from its current line: each line once, in order, and a failed line stops it until its fix runs it again.
    public func runFlow(_ key: String) async {
        guard let flow = flows[key], !flow.running else { return }
        flow.running = true
        flow.why = nil
        // The AI's pick is a command of its own, run before the first line and again by that line's fix: what the helper says
        // now decides it, not what it said when he tapped.
        if key == "ai", needsAICommand, let command = aiCommand {
            let started = await host.run(command)
            guard started.code == 0 else {
                flow.why = started.err.trimmed.isEmpty ? "Life couldn't start on this Mac." : started.err.trimmed
                flow.running = false
                return
            }
            needsAICommand = false
            await supervisor.restart()
            await refresh()
        }
        while flow.at < flow.lines.count {
            let line = flow.lines[flow.at]
            let outcome = await line.run()
            flow.opened = nil
            if case .failed(let why) = outcome {
                flow.why = why ?? line.why
                flow.running = false
                return
            }
            flow.at += 1
        }
        flow.running = false
    }
}

/// The helper refused a settings write; `why` is what it said, the words the step shows.
public struct SettingRefused: Error {
    public let why: String
}
