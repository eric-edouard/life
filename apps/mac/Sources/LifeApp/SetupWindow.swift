import AppKit
import CoreImage.CIFilterBuiltins
import Observation
import ServiceManagement
import SwiftUI

/// Life's setup window: the steps a Mac needs before Life runs on it (the approved design,
/// `docs/design/2026-11-28-onboarding`), at the step he last reached. One window kept between openings, a page per step
/// (`SetupSteps.swift`); sign-ins and payments open in his own browser, where his passwords are.
enum SetupWindow {
  /// The window and its model, kept between openings: opening setup again brings back the same one, with its place in the
  /// steps.
  @MainActor private static var window: NSWindow?
  @MainActor private static var setup: Setup?

  /// Setup, at the step he last reached or at `step`'s id (the menu's phone step), and reading again while it is open.
  @MainActor
  static func show(supervisor: Supervisor, step: String? = nil) {
    if let window, let setup {
      if let to = step.flatMap(SetupStep.init(rawValue:)) { setup.jump(to: to) }
      NSApp.activate()
      window.makeKeyAndOrderFront(nil)
      Task { await setup.start() }
      return
    }
    let setup = Setup(supervisor: supervisor, step: step.flatMap(SetupStep.init(rawValue:)))
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 780, height: 620),
      styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
    window.appearance = NSAppearance(named: .darkAqua)
    window.title = "Life"
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.backgroundColor = .black
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(rootView: SetupView(setup: setup))
    window.center()
    self.window = window
    self.setup = setup
    // However it closes (his hand, the phone pairing), the window stops reading the helper: nothing runs for a window
    // nobody sees.
    NotificationCenter.default.addObserver(
      forName: NSWindow.willCloseNotification, object: window, queue: .main
    ) { _ in MainActor.assumeIsolated { setup.pause() } }
    NSApp.activate()
    window.makeKeyAndOrderFront(nil)
    Task { await setup.start() }
  }

  /// Closed from the inside: the phone paired, and its step says this window closes.
  @MainActor
  static func close() {
    window?.close()
  }
}

/// The window's content: the step he is on, drawn over the brand's black.
struct SetupView: View {
  let setup: Setup

  var body: some View {
    VStack(spacing: 0) {
      // The title bar is transparent: the traffic lights keep their band, and the page starts under it.
      Color.clear.frame(height: 32)
      step
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Brand.bg)
    .foregroundStyle(Brand.fg)
    .environment(\.colorScheme, .dark)
  }

  @ViewBuilder private var step: some View {
    switch setup.step {
    case .computer: ComputerStep(setup: setup)
    case .you: YouStep(setup: setup)
    case .ai: AIStep(setup: setup)
    case .langs: LangsStep(setup: setup)
    case .sources: SourcesStep(setup: setup)
    case .messaging: MessagingStep(setup: setup)
    case .far: FarStep(setup: setup)
    case .backup: BackupStep(setup: setup)
    case .phone: PhoneStep(setup: setup)
    }
  }
}

/// The nine steps of setup, in the order he meets them, each drawn by its own view (`SetupSteps.swift`) and skipped once
/// its answer is known.
enum SetupStep: String, CaseIterable {
  case computer
  case you
  case ai
  case langs
  case sources
  case messaging
  case far
  case backup
  case phone
}

/// The setup's whole state: his answers, each flow's lines, what this Mac and the helper say, and the step he is on. The
/// views draw it and nothing else; every action here is one helper command, one settings write or one window.
@MainActor @Observable
final class Setup {
  /// Where his place is kept, so macOS's "Quit & Reopen" after Full Disk Access comes back to the same step; cleared when
  /// the phone pairs, which ends setup.
  static let keptStep = "setupStep"

  /// The languages setup offers, in the design's order, plus Other for languages outside local speech and Thai routing.
  static let languages = ["English", "French", "German", "Spanish", "Thai", "Italian", "Portuguese", "Other"]
  /// Fallback list until `life computer` answers with `localLanguages`.
  private static let fallbackLocalLanguages = ["English", "French", "German", "Spanish", "Italian", "Portuguese"]
  /// What each Mac reports for a language (`Locale`), so the Mac's own language starts ticked.
  private static let languageCodes = [
    "en": "English", "fr": "French", "de": "German", "es": "Spanish", "th": "Thai", "it": "Italian",
    "pt": "Portuguese",
  ]
  /// The three answers of "How far back", by the range's place: the helper offers exactly these three ranges.
  static let farAnswers = ["Read 3 months", "Read the last year", "Read everything"]
  /// The Mac's own language, named in English: Life writes his memory in it.
  private static let memoryLanguage =
    Locale(identifier: "en").localizedString(
      forLanguageCode: Locale.current.language.languageCode?.identifier ?? "en") ?? "English"

  let supervisor: Supervisor

  // Step 1: this Mac.
  private(set) var mac: Computer?
  // Step 2: him.
  var name = NSFullUserName()
  var email = ""
  var phone = ""
  // Step 3: how Life thinks.
  private(set) var ai: AIPick?
  /// Whether the AI's pick still has to be started: the command `pick` chose, run before its flow's first line and again
  /// by that line's fix, cleared once the command worked.
  private var needsAICommand = false
  // Step 4: his languages, and ElevenLabs' key when it is needed.
  var langs: Set<String> = []
  private(set) var voiceKeySet = false
  var elevenKey = ""
  private(set) var elevenWhy: String?
  // Step 5: what Life reads.
  private(set) var ticked: Set<String> = []
  private(set) var say: [String] = []
  private(set) var rowWhy: [String: String] = [:]
  var extraGoogle = ""
  private var askedFullDiskAccess = false
  // Step 7: how far back.
  private(set) var far: String?
  /// What the helper said when it refused a settings write: the step that asked shows it.
  private(set) var saveWhy: String?
  // Step 8: the copy.
  private(set) var folders: [CloudFolder] = []
  private(set) var folder: CloudFolder?
  private(set) var backupKey: String?
  private(set) var backupWhy: String?
  private(set) var hasBackup = false
  // Step 9: his phone.
  private(set) var qr: NSImage?
  private(set) var pairingCode = ""
  private(set) var loadingCode = false
  private(set) var codeExpired = false
  private(set) var pairingWhy: String?
  private var codeShown: Task<Void, Never>?
  private(set) var paired = false
  private(set) var pairedAtEntry = false
  private var phoneEntered = false
  // Every flow's lines, by the flow's name ("ai", "voice"): the steps that tick themselves.
  var flows: [String: Flow] = [:]
  // The helper's settings: what step 7 skips on, and the sources/defaults step 5 adds to.
  private(set) var sources: [String] = []
  private var hasAppointmentsCalendar = false
  private var hasDescribePhotos = false
  private var current: SetupStep
  private var polling: Task<Void, Never>?

  init(supervisor: Supervisor, step: SetupStep? = nil) {
    self.supervisor = supervisor
    current =
      step ?? UserDefaults.standard.string(forKey: Self.keptStep).flatMap(SetupStep.init(rawValue:)) ?? .computer
    // The Mac's own language is ticked first; English stands in when this Mac speaks another.
    let code = Locale.current.language.languageCode?.identifier ?? "en"
    langs = [Self.languageCodes[code] ?? "English"]
  }

  // MARK: - Reading

  /// The window opened: what this Mac is, the helper's answers, the settings, and a read every 3 seconds after.
  func start() async {
    if mac == nil {
      mac = await Helper.computer()
    }
    await refresh()
    if email.isEmpty { email = await Self.icloudAddress() }
    await readSettings()
    await readVoiceKey()
    poll()
  }

  /// The window closed: nothing is read for it any more.
  func pause() {
    polling?.cancel()
    polling = nil
  }

  /// The helper's own answer and its integrations, then what the steps do with a fresh read.
  func refresh() async {
    await supervisor.refresh()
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
    polling = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(3))
        guard let self, !Task.isCancelled else { return }
        await self.refresh()
      }
    }
  }

  /// The helper's settings as JSON (`life settings`): setup reads `backup` and `sources` there and writes only through it.
  /// Backup is marked ready only when its key is readable and any existing repository opens with it (never on
  /// `settings.json` alone, which survives restore without `backup.key`).
  private func readSettings(refreshVoice: Bool = true) async {
    let out = await Helper.run(["settings"]).out
    guard let json = (try? JSONSerialization.jsonObject(with: Data(out.utf8))) as? [String: Any] else { return }
    let repository = (json["backup"] as? [String: Any])?["repository"] as? String
    let ready = await Self.verifyBackup(repository)
    let becameReady = ready && !hasBackup
    hasBackup = ready
    sources = (json["sources"] as? [String]) ?? []
    hasAppointmentsCalendar = json["appointmentsCalendar"] != nil
    hasDescribePhotos = json["describePhotos"] != nil
    if refreshVoice && becameReady {
      _ = await Helper.run(["voice", "start", "--refresh"])
    }
  }

  /// Whether a restic repository spec points to a local path rather than a remote backend (`s3:`, `b2:`, `rest:`, …).
  nonisolated private static func isLocalRepository(_ repository: String) -> Bool {
    if repository == "~" || repository.hasPrefix("~/") || repository.hasPrefix("/") { return true }
    if repository.hasPrefix("./") || repository.hasPrefix("../") { return true }
    return !repository.contains(":")
  }

  /// Verifies that the configured backup repository has a readable key (`life voice backup-password`) and, when the
  /// restic repository is remote or already exists on disk, that `restic cat config` opens it with that key.
  nonisolated private static func verifyBackup(_ repository: String?) async -> Bool {
    guard let repository, !repository.isEmpty else { return false }
    let secret = await Helper.run(["voice", "backup-password"])
    let password = secret.out.trimmed
    guard secret.code == 0, !password.isEmpty else { return false }
    let local = isLocalRepository(repository)
    let repo = local ? expandTilde(repository) : repository
    if local {
      let config = (repo as NSString).appendingPathComponent("config")
      if !FileManager.default.fileExists(atPath: config) {
        // Fresh `backup start` before the first nightly `restic init`: the key exists and the chosen folder is reachable.
        let parent = (repo as NSString).deletingLastPathComponent
        return FileManager.default.fileExists(atPath: parent)
          || FileManager.default.fileExists(atPath: (parent as NSString).deletingLastPathComponent)
      }
    }
    var env = Helper.toolEnvironment
    env["RESTIC_PASSWORD"] = password
    env["RESTIC_REPOSITORY"] = repo
    let bundled = Bundle.main.bundleURL.appending(path: "Contents/Helpers/restic")
    let verified: (code: Int32, out: String, err: String)
    if FileManager.default.isExecutableFile(atPath: bundled.path) {
      verified = await Helper.run(executable: bundled, ["cat", "config"], environment: env)
    } else {
      verified = await Helper.run(
        executable: URL(filePath: "/usr/bin/env"), ["restic", "cat", "config"], environment: env)
    }
    return verified.code == 0
  }

  nonisolated private static func expandTilde(_ path: String) -> String {
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    if path == "~" { return home }
    if path.hasPrefix("~/") { return home + String(path.dropFirst()) }
    return path
  }

  /// One settings write, checked whole by the helper before anything is written (`life settings set`); what it said when it
  /// refused is kept for the step that asked.
  @discardableResult
  private func writeSettings(_ change: [String: Any]) async -> Bool {
    guard let data = try? JSONSerialization.data(withJSONObject: change),
      let json = String(data: data, encoding: .utf8)
    else { return false }
    let wrote = await Helper.run(["settings", "set", json])
    await readSettings()
    guard wrote.code == 0 else {
      let said = wrote.err.trimmed
      saveWhy = said.isEmpty ? "Life couldn't save that." : "Life couldn't save that: \(said)"
      return false
    }
    saveWhy = nil
    return true
  }

  /// What voice says of itself (`life voice status`): its ElevenLabs key is set when it says so.
  private func readVoiceKey() async {
    struct Voice: Decodable { let elevenLabsKey: Bool? }
    let out = await Helper.run(["voice", "status"]).out
    voiceKeySet = (try? JSONDecoder().decode(Voice.self, from: Data(out.utf8)))?.elevenLabsKey == true
  }

  /// The iCloud account's first address (`defaults read MobileMeAccounts Accounts`): what step 2 starts the email with,
  /// nothing on a Mac signed out of iCloud.
  private static func icloudAddress() async -> String {
    let out = await Helper.run(
      executable: URL(filePath: "/usr/bin/env"), ["defaults", "read", "MobileMeAccounts", "Accounts"],
      environment: Helper.toolEnvironment
    ).out
    let address = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
    return out.firstMatch(of: address).map { String($0.0) } ?? ""
  }

  // MARK: - The steps

  /// The steps whose answer he still has to give, in order: one whose answer is known is skipped.
  var live: [SetupStep] { SetupStep.allCases.filter { !isKnown($0) } }

  /// The step shown: the one he reached, or, once its answer is known, the next one still unanswered.
  var step: SetupStep {
    guard let at = SetupStep.allCases.firstIndex(of: current) else { return live.first ?? .phone }
    return SetupStep.allCases[at...].first { live.contains($0) } ?? live.first ?? .phone
  }

  /// Whether he has a step to go back to.
  var canGoBack: Bool {
    guard let at = live.firstIndex(of: step) else { return false }
    return at > 0
  }

  /// The window opened at a step by id (the menu's phone step): Back and the dots follow from there.
  func jump(to step: SetupStep) {
    guard live.contains(step) else { return }
    keep(step)
  }

  /// The answer's tap: the next step, kept, so a Quit & Reopen comes back to it.
  func advance() { move(1) }

  func back() { move(-1) }

  private func move(_ by: Int) {
    guard let at = live.firstIndex(of: step) else { return }
    keep(live[min(max(at + by, 0), live.count - 1)])
  }

  private func keep(_ step: SetupStep) {
    current = step
    UserDefaults.standard.set(step.rawValue, forKey: Self.keptStep)
  }

  /// Which answers make a step unnecessary: the AI's only once it works, so a broken one keeps its step.
  private func isKnown(_ step: SetupStep) -> Bool {
    switch step {
    case .you: return supervisor.info?.started == true
    case .ai: return supervisor.info?.started == true && ai == nil && aiIntegration?.state == .working
    case .far: return aiIntegration?.howFarBack?.picked != nil
    case .backup: return hasBackup && backupKey == nil
    case .computer, .langs, .sources, .messaging, .phone: return false
    }
  }

  /// The AI's integration: what "How far back" prices, and where DeepSeek's first word shows.
  var aiIntegration: Integration? { supervisor.integrations.first { $0.id == "ai" } }

  // MARK: - Step 1: this Mac

  /// Step 1's answer: Life opens at login from now on.
  func begin() {
    try? SMAppService.mainApp.register()
    advance()
  }

  // MARK: - Step 3: how Life thinks

  /// He picked how Life thinks: the flow's lines, then the command it starts with. A tap while the flow runs changes
  /// nothing, since two commands would race for the same settings.
  func pick(_ pick: AIPick) async {
    guard flows["ai"]?.running != true else { return }
    ai = pick
    needsAICommand = true
    flows["ai"] = Flow(lines: aiLines(pick))
    await runFlow("ai")
  }

  /// Strips spaces and punctuation from a phone input; valid when it matches E.164 (`+<6–15 digits>`).
  static func cleanPhone(_ raw: String) -> String {
    raw.trimmed.replacingOccurrences(of: #"[\s().-]+"#, with: "", options: .regularExpression)
  }

  var hasInvalidPhone: Bool {
    guard !phone.trimmed.isEmpty else { return false }
    return Self.cleanPhone(phone).wholeMatch(of: /^\+\d{6,15}$/) == nil
  }

  /// The command a pick runs, from what the helper says now: `ai` once Life runs, else `init` with his name,
  /// his email, optional phone and the Mac's language.
  private var aiCommand: [String]? {
    guard let ai else { return nil }
    if supervisor.info?.started == true { return ["ai", ai.rawValue] }
    let normalized = Self.cleanPhone(phone)
    let phoneArgs = !normalized.isEmpty && !hasInvalidPhone ? ["--phone", normalized] : []
    return ["init", "--name", name, "--engine", ai.rawValue, "--language", Self.memoryLanguage]
      + (email.trimmed.isEmpty ? [] : ["--email", email.trimmed])
      + phoneArgs
  }

  /// Step 3's lines, in the design's order: Claude found or installed and signed in, then OpenRouter's key, its credits
  /// and a first word with DeepSeek. A failed line stops the flow until its fix runs it again.
  private func aiLines(_ pick: AIPick) -> [FlowLine] {
    var lines: [FlowLine] = []
    if pick != .openrouter { lines += claudeLines() }
    if pick != .claude { lines += openRouterLines() }
    return lines
  }

  /// Claude Code, on this Mac or installed here, then his own sign-in: the helper's `sign-in` commands do both, so the
  /// app only reads their lines.
  private func claudeLines() -> [FlowLine] {
    [
      FlowLine(
        text: "Claude Code, found on this Mac", wait: "Checking…", why: "Claude Code didn't install.",
        fix: "Try again"
      ) { [weak self] in
        let code = await Helper.stream(["sign-in", "claude", "install"]) { line in
          if line == "installing" {
            self?.reword("ai", at: 0, text: "Install Claude Code", wait: "Installing…")
          }
        }
        return code == 0 ? .done : .failed(nil)
      },
      FlowLine(
        text: "Sign in to Claude", wait: "Waiting for you to sign in…",
        why: "You didn't finish signing in to Claude.", fix: "Try again"
      ) {
        let code = await Helper.stream(["sign-in", "claude"]) { _ in }
        return code == 0 ? .done : .failed(nil)
      },
    ]
  }

  /// OpenRouter's key and its $10 of credits, then the first word DeepSeek answers: the flow that makes a memory possible.
  private func openRouterLines() -> [FlowLine] {
    [
      FlowLine(
        text: "Sign in to OpenRouter, or make an account",
        wait: "Waiting for you to allow Life…",
        why: "You didn't allow Life on OpenRouter.", fix: "Try again"
      ) { [weak self] in
        guard let self else { return .failed(nil) }
        let code = await Helper.stream(["sign-in", "openrouter"]) { line in
          guard line.hasPrefix("open: "), let page = URL(string: String(line.dropFirst(6))) else { return }
          self.open(page, in: "ai")
        }
        guard code == 0 else { return .failed(nil) }
        // Back he comes, from the browser he allowed Life in.
        NSApp.activate()
        await self.supervisor.restart()
        return .done
      },
      FlowLine(
        text: "Add $10 of credits to start", wait: "Waiting for your credits…",
        why: "No credits yet: the payment didn't go through.", fix: "Open the payment again"
      ) { [weak self] in
        guard let self else { return .failed(nil) }
        self.open(URL(string: "https://openrouter.ai/settings/credits")!, in: "ai")
        // The balance decides, read every few seconds for ten minutes; Life comes back to the front once it's in.
        for _ in 0..<200 {
          await self.supervisor.refresh()
          if self.creditsDone {
            NSApp.activate()
            return .done
          }
          try? await Task.sleep(for: .seconds(3))
        }
        return .failed(nil)
      },
      FlowLine(
        text: "A first word with DeepSeek", wait: "Asking…", why: "DeepSeek didn't answer yet.",
        fix: "Try again"
      ) { [weak self] in
        guard let self else { return .failed(nil) }
        for _ in 0..<40 {
          await self.supervisor.refreshIntegrations()
          if self.aiIntegration?.state == .working { return .done }
          try? await Task.sleep(for: .seconds(3))
        }
        return .failed(nil)
      },
    ]
  }

  /// A page a line waits on, in his default browser; the flow keeps it for the link to his other browsers.
  private func open(_ page: URL, in flow: String) {
    flows[flow]?.opened = page
    Browser.open(page)
  }

  /// Where he makes his ElevenLabs key: the page the voice flow opens, and the one its link opens again.
  static let elevenLabsKeys = URL(string: "https://elevenlabs.io/app/settings/api-keys")!

  /// Whether OpenRouter's credits reached Life: the AI integration's own `credits` requirement is done.
  private var creditsDone: Bool {
    aiIntegration?.requirements.contains { $0.kind == "credits" && $0.done } == true
  }

  // MARK: - Step 4: his languages

  /// The languages local speech handles on this Mac, read from `life computer`.
  var localLanguages: [String] {
    mac?.localLanguages ?? Self.fallbackLocalLanguages
  }

  /// The languages he ticked that this Mac can't hear: what ElevenLabs hears.
  var hearsElsewhere: [String] {
    Self.languages.filter { langs.contains($0) && !localLanguages.contains($0) }
  }

  /// Voice's language mode (its `transcriber` switch) from his languages: all on this Mac, ElevenLabs for Thai
  /// (`speech` mode routes Thai turns only), or ElevenLabs whole when this Mac can't hear locally or Other is ticked.
  var languageMode: String {
    if mac?.capable != true || langs.contains("Other") { return "scribe" }
    return hearsElsewhere.isEmpty ? "local" : "speech"
  }

  /// A language's pill: ticking one is the whole answer, so it is taken at once (keeping at least one ticked).
  func toggle(_ language: String) {
    if langs.contains(language) {
      if langs.count > 1 { langs.remove(language) }
    } else {
      langs.insert(language)
    }
  }

  /// "Set up ElevenLabs": their API keys page in his browser, then the field where he pastes his key.
  func setUpElevenLabs() async {
    flows["voice"] = Flow(lines: [
      FlowLine(text: "Sign in to ElevenLabs, or make an account") {
        Browser.open(Self.elevenLabsKeys)
        return .done
      }
    ])
    await runFlow("voice")
  }

  /// The Save chip under the key field: voice keeps the key (`voice key elevenLabsKey`, on stdin, never an argument),
  /// and its own words are the line's why when it fails.
  func saveElevenLabsKey() async {
    let saved = await Helper.run(["voice", "key", "elevenLabsKey"], input: elevenKey)
    guard saved.code == 0 else {
      elevenWhy = saved.err.trimmed.isEmpty ? "That key didn't work." : saved.err.trimmed
      return
    }
    elevenWhy = nil
    elevenKey = ""
    await readVoiceKey()
  }

  /// The languages answered: voice starts on this Mac (`life voice start`; its own words show in the menu if it can't),
  /// and the pendant becomes a source Life reads.
  func startVoice() async {
    _ = await Helper.run(["voice", "start"])
    _ = await Helper.run(["voice", "language-mode", languageMode])
    if !sources.contains("voice") {
      await writeSettings(["sources": sources + ["voice"]])
      await supervisor.restart()
    }
    advance()
  }

  /// The ElevenLabs lines when voice already has its key: both show done, as if he had just given it.
  var elevenDone: Flow {
    Flow(
      lines: [
        FlowLine(text: "Sign in to ElevenLabs, or make an account"),
        FlowLine(text: "Paste your key here"),
      ], at: 2)
  }

  // MARK: - Step 5: what Life reads

  /// The sources setup offers, Google first, without Gmail duplicate, Apple Health (enabled automatically from iPhone)
  /// or Payments (its `payments` setting, nothing to turn on here).
  var sourceIntegrations: [Integration] {
    let all = supervisor.integrations.filter {
      $0.group == "sources" && $0.id != "source:gmail" && $0.id != "source:apple-health"
        && $0.id != "payments"
    }
    return all.filter { $0.id == "google" } + all.filter { $0.id != "google" }
  }

  /// The messaging integrations setup offers on this Mac, WhatsApp first.
  var messagingIntegrations: [Integration] {
    let all = supervisor.integrations.filter { $0.group == "messaging" }
    return all.filter { $0.id == "network:whatsapp" } + all.filter { $0.id != "network:whatsapp" }
  }

  /// Whether at least one source or messaging app is already turned on.
  var hasEnabledSources: Bool {
    sourceIntegrations.contains(where: \.isOn) || messagingIntegrations.contains(where: \.isOn)
  }

  /// Whether Google is already signed in and working.
  var isGoogleConnected: Bool {
    supervisor.integrations.first { $0.id == "google" }?.state == .working
  }

  /// The sources that need Full Disk Access, which macOS grants by hand in System Settings, and the rest.
  var permissionSources: [Integration] { sourceIntegrations.filter(\.needsFullDiskAccess) }
  var otherSources: [Integration] { sourceIntegrations.filter { !$0.needsFullDiskAccess } }

  /// Whether any messaging app is turned on (WhatsApp reader or a linked bridge).
  var hasEnabledMessaging: Bool { messagingIntegrations.contains(where: \.isOn) }

  /// Enables WhatsApp's Mac app reader (under Full Disk Access) and restarts the supervisor so it starts reading.
  func enableWhatsAppReader() async {
    await readSettings(refreshVoice: false)
    guard !sources.contains("whatsapp") else { return }
    let ok = await writeSettings(["sources": sources + ["whatsapp"]])
    guard ok else { return }
    await supervisor.restart()
    await refresh()
  }

  /// Opens the Mac-native bridge sign-in window for `integration` (WhatsApp send bridge, Telegram, LINE, Instagram, Messenger, LinkedIn).
  func openNetworkSignIn(_ integration: Integration) {
    guard let network = integration.network else { return }
    NetworkSignInWindow.show(network: network, title: integration.name, supervisor: supervisor) { [weak self] in
      Task {
        await self?.readSettings(refreshVoice: false)
        await self?.refresh()
      }
    }
  }

  /// A source's tick: only while it is off; a row that is on shows ticked and stays.
  func toggle(_ integration: Integration) {
    guard integration.state == .off else { return }
    if ticked.contains(integration.id) { ticked.remove(integration.id) } else { ticked.insert(integration.id) }
  }

  /// The ticked sources, as the integrations read now.
  var tickedSources: [Integration] { sourceIntegrations.filter { ticked.contains($0.id) || $0.isOn } }

  /// Whether any ticked row is still off and needs connecting before advancing.
  var hasFreshTickedSources: Bool { tickedSources.contains { $0.state == .off } }

  /// Whether Full Disk Access is granted: the server's own answer, the permission requirement's `done`.
  var fullDiskAccess: Bool {
    supervisor.integrations.contains { $0.fullDiskAccessRequirement?.done == true }
  }

  /// The answer: what connecting would do, none while a ticked row connects or waits in System Settings, and what is
  /// left once nothing more can be done here.
  var sourcesAnswer: String? {
    let on = tickedSources
    if on.isEmpty { return "Skip for now" }
    if on.contains(where: { $0.state == .connecting || $0.state == .waitingOnUser }) { return nil }
    let fresh = on.filter { $0.state == .off }.count
    if fresh > 0 { return "Connect \(fresh)" }
    let broken = on.filter { $0.state == .broken }.count
    return broken > 0 ? "Continue, fix \(broken) later" : "Continue"
  }

  /// Primary button on Step 5: connects newly ticked sources, or advances when none remain to connect.
  func connectOrAdvance() async {
    if hasFreshTickedSources {
      await connect()
    } else {
      advance()
    }
  }

  /// Local Gregorian calendar day (`YYYY-MM-DD`) in the Mac's current timezone, for `describePhotos.from`.
  private static func localToday() -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .current
    let parts = calendar.dateComponents([.year, .month, .day], from: Date())
    return String(format: "%04d-%02d-%02d", parts.year ?? 2026, parts.month ?? 1, parts.day ?? 1)
  }

  /// The answer "Connect": Google's consent first (it opens in his browser), then every other ticked row becomes a source
  /// the helper reads, and Life starts again on the settings that say so.
  func connect() async {
    var added: [String] = []
    var googleAccount: String?
    for integration in tickedSources where integration.state == .off {
      if integration.id == "google" {
        let address = email.trimmed
        guard !address.isEmpty else {
          rowWhy["google"] = "Life needs your email address to sign in to Google."
          continue
        }
        let signedIn = await Helper.run(["connect-google", address])
        guard signedIn.code == 0 else {
          rowWhy["google"] = signedIn.err.trimmed
          continue
        }
        rowWhy["google"] = nil
        googleAccount = address
        added.append("gmail")
      } else if integration.id.hasPrefix("source:") {
        added.append(String(integration.id.dropFirst("source:".count)))
      }
    }
    if !added.isEmpty {
      await readSettings(refreshVoice: false)
      var patch: [String: Any] = ["sources": sources + added.filter { !sources.contains($0) }]
      if let googleAccount, !hasAppointmentsCalendar {
        patch["appointmentsCalendar"] = ["account": googleAccount, "calendar": "primary"]
      }
      if added.contains("photos"), !hasDescribePhotos {
        patch["describePhotos"] = ["from": Self.localToday()]
      }
      await writeSettings(patch)
      await supervisor.restart()
    }
    await refresh()
  }

  /// Connects an additional Google account (e.g. work + personal) after Google is already connected.
  func connectAnotherGoogle() async {
    let address = extraGoogle.trimmed
    guard address.contains("@") else {
      rowWhy["google"] = "Enter a Google email address to connect."
      return
    }
    let signedIn = await Helper.run(["connect-google", address])
    guard signedIn.code == 0 else {
      rowWhy["google"] = signedIn.err.trimmed.isEmpty ? "Google sign-in didn't finish." : signedIn.err.trimmed
      return
    }
    rowWhy["google"] = nil
    extraGoogle = ""
    await refresh()
  }

  /// macOS hasn't granted Full Disk Access to what he ticked: System Settings opens beside the window, and the page says
  /// what to switch, then what macOS asks once it is on.
  private func askForFullDiskAccess() {
    let candidates = step == .messaging ? messagingIntegrations.filter(\.isOn) : tickedSources
    let waiting = candidates.contains {
      $0.needsFullDiskAccess && ($0.state == .waitingOnUser || $0.state == .broken)
    }
    guard waiting, !askedFullDiskAccess else { return }
    askedFullDiskAccess = true
    openFullDiskAccess()
    say = [
      "System Settings opened beside this window. Switch Life on.",
      "Choose Quit & Reopen when macOS asks: Life comes back right here.",
    ]
  }

  /// Full Disk Access' own pane in System Settings, macOS draws it: never a drawn copy behind it.
  func openFullDiskAccess() {
    guard
      let url = URL(
        string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
    else { return }
    NSWorkspace.shared.open(url)
  }

  // MARK: - Step 7: how far back

  /// The range "How far back" would read from: Life's pick from the server until he picks another.
  var farPicked: Integration.HowFarBack.Choice? {
    guard let choices = aiIntegration?.howFarBack?.choices, !choices.isEmpty else { return nil }
    return choices.first { $0.from == far } ?? choices.first { $0.pick == true } ?? choices[0]
  }

  /// The sources and messaging apps that already hold something, and what: the tile above the ranges.
  var holdingSources: [Integration] {
    supervisor.integrations.filter {
      ($0.group == "sources" || $0.group == "messaging") && $0.isOn && $0.holds != nil
    }
  }

  /// A range tapped: it shows chosen at once, and the answer names it.
  func select(far day: String) { far = day }

  /// "How far back" answered: the day he picked goes into the settings, which the night reads from there on. A write the
  /// helper refused keeps the step, with its words.
  func read(from day: String) async {
    far = day
    guard await writeSettings(["backfillFrom": day]) else { return }
    await supervisor.refresh()
    advance()
  }

  // MARK: - Step 8: the copy

  /// The cloud folders this Mac already has (`life backup folders`), the first one picked.
  func readFolders() async {
    let out = await Helper.run(["backup", "folders"]).out
    folders = (try? JSONDecoder().decode([CloudFolder].self, from: Data(out.utf8))) ?? []
    if folder == nil { folder = folders.first }
  }

  /// "Back up here": the helper mints the key and prints it once; that key is the page's whole body until he saved it.
  func startBackup() async {
    guard let folder else { return }
    let made = await Helper.run(["backup", "start", folder.path])
    guard made.code == 0 else {
      backupWhy = made.err.trimmed.isEmpty ? "Life couldn't make its copy there." : made.err.trimmed
      return
    }
    backupWhy = nil
    backupKey = made.out.trimmed
    await readSettings(refreshVoice: false)
    _ = await Helper.run(["voice", "start", "--refresh"])
  }

  /// "I saved it": the key leaves the page, and the last step comes.
  func savedKey() {
    backupKey = nil
    advance()
  }

  /// A folder tapped: where the copy would go.
  func select(folder picked: CloudFolder) { folder = picked }

  /// The cloud a copy would go to, by the folder's first name: what may never read his key.
  var provider: String {
    guard let folder else { return "Life" }
    return folder.name.components(separatedBy: " ").first ?? "Life"
  }

  // MARK: - Step 8: his phone

  /// The phone step shown: whether Life was already paired when he came (then nothing closes this window),
  /// and automatically generates a fresh 5-minute QR code so he never hits a redundant second button.
  func enterPhone() {
    pairedAtEntry = supervisor.info?.phonePaired == true
    phoneEntered = true
    paired = false
    if qr == nil && !loadingCode {
      showCode()
    }
  }

  /// A fresh pairing link (`life pair --link`), its QR and the code inside it that an assistant asks him for,
  /// gone after its 5 minutes: the QR carries voice's device token, so it never sits on an unattended screen.
  func showCode() {
    codeShown?.cancel()
    loadingCode = true
    codeExpired = false
    pairingWhy = nil
    codeShown = Task {
      let result = await Helper.run(["pair", "--link"])
      guard !Task.isCancelled else { return }
      loadingCode = false
      let out = result.out.trimmed
      guard result.code == 0, let link = URL(string: out), let image = QR.image(out) else {
        let detail = result.err.trimmed
        pairingWhy = detail.isEmpty ? "Could not create a pairing code." : detail
        return
      }
      pairingCode =
        URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code" }?.value ?? ""
      qr = image
      try? await Task.sleep(for: .seconds(300))
      guard !Task.isCancelled else { return }
      hideCode(expired: true)
    }
  }

  /// The code off the screen: its 5 minutes are up, or he left the step.
  func hideCode(expired: Bool = false) {
    codeShown?.cancel()
    loadingCode = false
    qr = nil
    pairingCode = ""
    codeExpired = expired
  }

  /// The window closes by itself only when the phone pairs while this step shows, and never when he opened it with a
  /// phone already paired; three seconds after, so he reads that it happened.
  private func watchPhone() {
    guard phoneEntered, step == .phone, !pairedAtEntry, !paired, supervisor.info?.phonePaired == true else { return }
    paired = true
    UserDefaults.standard.removeObject(forKey: Self.keptStep)
    Task {
      try? await Task.sleep(for: .seconds(3))
      SetupWindow.close()
    }
  }

  // MARK: - Flows

  /// Runs a flow from its current line: each line once, in order, and a failed line stops it until its fix runs it again.
  func runFlow(_ key: String) async {
    guard let flow = flows[key], !flow.running else { return }
    flow.running = true
    flow.why = nil
    // The AI's pick is a command of its own, run before the first line and again by that line's fix: what the helper says
    // now decides it, not what it said when he tapped.
    if key == "ai", needsAICommand, let command = aiCommand {
      let started = await Helper.run(command)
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

  /// A line whose words depend on what it found (Claude Code, there or not) says so before it goes on.
  private func reword(_ key: String, at index: Int, text: String, wait: String) {
    guard let flow = flows[key], flow.lines.indices.contains(index) else { return }
    flow.lines[index].text = text
    flow.lines[index].wait = wait
  }
}

/// A cloud folder the helper offers a copy in (`life backup folders`), named as he knows it, with what its volume has free when it can be read.
struct CloudFolder: Decodable, Identifiable {
  let name: String
  let path: String
  let free: String?

  var id: String { path }
}

/// One line of a flow: what it does, how long he may wait for it, and the one fix offered when it fails.
struct FlowLine {
  var text: String
  var wait = ""
  /// What to say when it fails without words of its own, and the one chip that runs it again.
  var why = ""
  var fix = ""
  /// Runs it, and how it ended.
  var run: @MainActor () async -> Outcome = { .done }

  /// How a line ended: done, or failed with the words to show (`nil` when the line's own `why` says it).
  enum Outcome {
    case done
    case failed(String?)
  }
}

/// A flow's progress: its lines in order, the one running, and, when one failed, his why until its fix runs it again.
@MainActor @Observable
final class Flow {
  var lines: [FlowLine]
  var at: Int
  var why: String?
  var running = false
  /// The page the running line opened in his browser: the step offers his other browsers for it.
  var opened: URL?

  init(lines: [FlowLine], at: Int = 0) {
    self.lines = lines
    self.at = at
  }

  /// Whether every line has run: the flow's answer is there.
  var done: Bool { at >= lines.count }

  /// Whether the line now showing failed: the flow stopped on it.
  var failed: Bool { why != nil }
}

/// The pairing link as a QR code: the system's generator, its squares dark, so the page's cream shows between them (and
/// stays the quiet zone a camera needs).
enum QR {
  static func image(_ text: String) -> NSImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    filter.correctionLevel = "M"
    guard let code = filter.outputImage,
      // The generator draws black squares on white; the white becomes nothing, so the page's cream shows between them.
      let drawn = CIContext().createCGImage(
        code.applyingFilter(
          "CIFalseColor",
          parameters: ["inputColor0": CIColor.black, "inputColor1": CIColor.clear]),
        from: code.extent)
    else { return nil }
    return NSImage(cgImage: drawn, size: NSSize(width: drawn.width, height: drawn.height))
  }
}

extension String {
  /// The words without the blank lines a command's output carries.
  var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

extension Data {
  /// Base64 as OAuth exchanges it: URL-safe letters, no padding.
  var base64URL: String {
    base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}

/// Step 3's three answers (`init --engine`'s own names): where his words go, and what each costs.
enum AIPick: String, CaseIterable, Identifiable {
  case claude
  case openrouter
  case both

  var id: String { rawValue }

  /// The card's name: the plan he is on, not the company's model.
  var name: String {
    switch self {
    case .claude: "Claude"
    case .openrouter: "DeepSeek"
    case .both: "Both"
    }
  }

  /// Where his words go, in one line, as the design says it.
  var line: String {
    switch self {
    case .claude:
      "Your words go to Anthropic. Uses your Claude Pro or Max plan; usually the best answers."
    case .openrouter:
      "Your words go to OpenRouter, then to DeepSeek V4.1 Flash, only at providers that keep nothing."
    case .both:
      "Your memory on DeepSeek, Life's agents on Claude. Your words go to both."
    }
  }

  /// What it costs, at the card's right.
  var fig: String {
    switch self {
    case .claude: "in your plan"
    case .openrouter: "$5–20"
    case .both: ""
    }
  }

  var figSmall: String? { self == .openrouter ? "a month, by use" : nil }
}
