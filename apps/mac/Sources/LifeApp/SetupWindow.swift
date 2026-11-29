import AppKit
import CoreImage.CIFilterBuiltins
import CryptoKit
import Observation
import ServiceManagement
import SwiftUI

/// Life's setup window: the steps a Mac needs before Life runs on it (the approved design,
/// `docs/design/2026-11-28-onboarding`), at the step he last reached. One window kept between openings, a page per step
/// (`SetupSteps.swift`), and a page opened inside it when a sign-in or a payment needs one (`WebSheet.swift`).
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

/// The window's content: the step he is on, drawn over the brand's black, and the page opened inside it when there is one.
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
    .overlay {
      if setup.sheet.isOpen { WebSheetView(sheet: setup.sheet) }
    }
  }

  @ViewBuilder private var step: some View {
    switch setup.step {
    case .computer: ComputerStep(setup: setup)
    case .you: YouStep(setup: setup)
    case .ai: AIStep(setup: setup)
    case .langs: LangsStep(setup: setup)
    case .sources: SourcesStep(setup: setup)
    case .far: FarStep(setup: setup)
    case .backup: BackupStep(setup: setup)
    case .phone: PhoneStep(setup: setup)
    }
  }
}

/// The eight steps of setup, in the order he meets them, each drawn by its own view (`SetupSteps.swift`) and skipped once
/// its answer is known.
enum SetupStep: String, CaseIterable {
  case computer
  case you
  case ai
  case langs
  case sources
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

  /// The languages setup offers, in the design's order.
  static let languages = ["English", "French", "German", "Spanish", "Thai", "Italian", "Portuguese"]
  /// What local speech hears: every one of them but Thai.
  static let heardHere = ["English", "French", "German", "Spanish", "Italian", "Portuguese"]
  /// What each Mac reports for a language (`Locale`), so the Mac's own language starts ticked.
  private static let languageCodes = [
    "en": "English", "fr": "French", "de": "German", "es": "Spanish", "th": "Thai", "it": "Italian",
    "pt": "Portuguese",
  ]
  /// The three answers of "How far back", by the range's place: the helper offers exactly these three ranges.
  static let farAnswers = ["Read 3 months", "Read the last year", "Read everything"]
  /// OpenRouter's loopback address: the page inside Life's window returns its code there, so nothing listens on a port.
  private static let openRouterCallback = "http://localhost:3000/life"

  let supervisor: Supervisor
  /// The page opened inside the window, when a sign-in or a payment needs one.
  let sheet = WebSheet()

  // Step 1: this Mac.
  private(set) var mac: MacFacts?
  // Step 2: him.
  var name = NSFullUserName()
  var email = ""
  // Step 3: how Life thinks.
  private(set) var ai: AIPick?
  // Step 4: his languages, and ElevenLabs' key when it is needed.
  var langs: Set<String> = []
  private(set) var voiceKeySet = false
  var elevenKey = ""
  private(set) var elevenWhy: String?
  // Step 5: what Life reads.
  private(set) var ticked: Set<String> = []
  private(set) var say: [String] = []
  private(set) var rowWhy: [String: String] = [:]
  private var askedFullDiskAccess = false
  // Step 6: how far back.
  private(set) var far: String?
  // Step 7: the copy.
  private(set) var folders: [String] = []
  private(set) var folder: String?
  private(set) var backupKey: String?
  private(set) var backupWhy: String?
  private(set) var hasBackup = false
  // Step 8: his phone.
  private(set) var qr: NSImage?
  private(set) var pairingCode = ""
  private(set) var paired = false
  private var pairedAtEntry = false
  private var phoneEntered = false
  /// The command the AI's pick runs (`init`, else `engine`), until it works: the first line stands for it.
  private var aiCommand: [String]?
  // Every flow's lines, by the flow's name ("ai", "voice"): the steps that tick themselves.
  var flows: [String: Flow] = [:]
  // The helper's settings: what step 7 skips on, and the sources step 5 adds to.
  private(set) var sources: [String] = []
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
      mac = await MacFacts.read()
      if email.isEmpty { email = await Self.icloudAddress() }
    }
    await refresh()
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
    if step == .sources { askForFullDiskAccess() }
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
  private func readSettings() async {
    let out = await Helper.run(["settings"]).out
    guard let json = (try? JSONSerialization.jsonObject(with: Data(out.utf8))) as? [String: Any] else { return }
    hasBackup = json["backup"] != nil
    sources = (json["sources"] as? [String]) ?? []
  }

  /// One settings write, checked whole by the helper before anything is written (`life settings set`).
  @discardableResult
  private func writeSettings(_ change: [String: Any]) async -> Bool {
    guard let data = try? JSONSerialization.data(withJSONObject: change),
      let json = String(data: data, encoding: .utf8)
    else { return false }
    let wrote = await Helper.run(["settings", "set", json])
    await readSettings()
    return wrote.code == 0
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
    let out = await Shell.run(["defaults", "read", "MobileMeAccounts", "Accounts"]).out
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

  /// Which answers make a step unnecessary.
  private func isKnown(_ step: SetupStep) -> Bool {
    switch step {
    case .you: return supervisor.info?.started == true
    case .ai: return supervisor.info?.started == true && ai == nil
    case .far: return aiIntegration?.howFarBack?.picked != nil
    case .backup: return hasBackup && backupKey == nil
    case .computer, .langs, .sources, .phone: return false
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

  /// He picked how Life thinks: `init` on a new Life (it needs the engine), else the engine switch, then the flow's
  /// lines. The command's error is the first line's why, and its fix runs both again.
  func pick(_ pick: AIPick) async {
    ai = pick
    flows["ai"] = Flow(lines: aiLines(pick))
    aiCommand =
      supervisor.info?.started == true
      ? ["engine", pick.rawValue]
      : ["init", "--name", name, "--engine", pick.rawValue] + (email.isEmpty ? [] : ["--email", email])
    await runFlow("ai")
  }

  /// Step 3's lines, in the design's order: Claude found or installed and signed in, then OpenRouter's key, its credits
  /// and a first word with DeepSeek. A failed line stops the flow until its fix runs it again.
  private func aiLines(_ pick: AIPick) -> [FlowLine] {
    var lines: [FlowLine] = []
    if pick != .openrouter { lines += claudeLines() }
    if pick != .claude { lines += openRouterLines() }
    return lines
  }

  /// Claude Code, on this Mac or installed here, then his own sign-in: read from `claude` itself, so no other install
  /// answers for it.
  private func claudeLines() -> [FlowLine] {
    [
      FlowLine(
        text: "Claude Code, found on this Mac", wait: "Checking…", why: "Claude Code didn't install.",
        fix: "Try again"
      ) { [weak self] in
        // Found by its own version, on the helper's PATH: it installs where only that PATH looks.
        if await Shell.run(["claude", "--version"]).code == 0 { return nil }
        self?.reword("ai", at: 0, text: "Install Claude Code", wait: "Installing…")
        let installed = await Shell.run(["/bin/bash", "-c", "curl -fsSL https://claude.ai/install.sh | bash"])
        return installed.code == 0 ? nil : ""
      },
      FlowLine(
        text: "Sign in to Claude", wait: "Waiting for you to sign in…",
        why: "You didn't finish signing in to Claude.", fix: "Try again"
      ) {
        if await Shell.claudeSignedIn() { return nil }
        // Its own sign-in opens the browser and ends with it; the status decides, so a stray window changes nothing.
        let login = Shell.spawn(["claude", "auth", "login"])
        defer { login?.terminate() }
        for _ in 0..<300 {
          try? await Task.sleep(for: .seconds(2))
          if Task.isCancelled { return "" }
          if await Shell.claudeSignedIn() { return nil }
        }
        return ""
      },
    ]
  }

  /// OpenRouter's key and its $10 of credits, then the first word DeepSeek answers: the flow that makes a memory possible.
  private func openRouterLines() -> [FlowLine] {
    [
      FlowLine(
        text: "Sign in to OpenRouter, or make an account", wait: "Waiting for you to allow Life…",
        why: "The page closed before you allowed Life.", fix: "Try again"
      ) { [weak self] in
        guard let self else { return "" }
        return await self.openRouterKey() == nil ? "" : nil
      },
      FlowLine(
        text: "Add $10 of credits to start", wait: "Waiting for your credits…",
        why: "No credits yet: the payment didn't go through.", fix: "Open the payment again"
      ) { [weak self] in
        guard let self else { return "" }
        await self.sheet.open(URL(string: "https://openrouter.ai/settings/credits")!)
        await self.supervisor.refresh()
        return self.creditsDone ? nil : ""
      },
      FlowLine(
        text: "A first word with DeepSeek", wait: "Asking…", why: "DeepSeek didn't answer yet.",
        fix: "Try again"
      ) { [weak self] in
        guard let self else { return "" }
        for _ in 0..<40 {
          await self.supervisor.refreshIntegrations()
          if self.aiIntegration?.state == "working" { return nil }
          try? await Task.sleep(for: .seconds(3))
        }
        return ""
      },
    ]
  }

  /// Whether OpenRouter's credits reached Life: the AI integration's own `credits` requirement is done.
  private var creditsDone: Bool {
    aiIntegration?.requirements.contains { $0.kind == "credits" && $0.done } == true
  }

  /// OpenRouter's key, made by its own sign-in inside Life's window: a code of his own (PKCE), caught on a loopback
  /// address no server listens on, then the key its exchange mints. Kept in the Keychain, where the helper reads it.
  private func openRouterKey() async -> String? {
    // PKCE: only this Mac knows the verifier the challenge was made from, and the state proves the answer is ours.
    let verifier = Self.random(32)
    let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
    let state = Self.random(16)
    guard var url = URLComponents(string: "https://openrouter.ai/auth") else { return nil }
    url.queryItems = [
      URLQueryItem(name: "callback_url", value: Self.openRouterCallback),
      URLQueryItem(name: "code_challenge", value: challenge),
      URLQueryItem(name: "code_challenge_method", value: "S256"),
      URLQueryItem(name: "state", value: state),
      URLQueryItem(name: "limit", value: "20"),
      URLQueryItem(name: "key_label", value: "Life"),
    ]
    guard let page = url.url,
      case .caught(let back) = await sheet.open(page, until: Self.isOpenRouterCallback),
      let items = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems,
      items.first(where: { $0.name == "state" })?.value == state,
      let code = items.first(where: { $0.name == "code" })?.value
    else { return nil }
    var request = URLRequest(url: URL(string: "https://openrouter.ai/api/v1/auth/keys")!)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONSerialization.data(
      withJSONObject: ["code": code, "code_verifier": verifier, "code_challenge_method": "S256"])
    guard let (data, _) = try? await URLSession.shared.data(for: request),
      let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let key = answer["key"] as? String
    else { return nil }
    Keychain.write(supervisor.info?.engineKeys["openrouter"]?.first ?? "OPENROUTER_API_KEY", key)
    await supervisor.restart()
    return key
  }

  /// Whether a page is on OpenRouter's loopback address: the one the sign-in returns its code to.
  private static func isOpenRouterCallback(_ url: URL) -> Bool {
    url.host() == "localhost" && url.port == 3000 && url.path() == "/life"
  }

  /// Random bytes as OAuth exchanges them: base64url, no padding.
  private static func random(_ count: Int) -> String {
    Data((0..<count).map { _ in UInt8.random(in: .min ... .max) }).base64URL
  }

  // MARK: - Step 4: his languages

  /// Whether ElevenLabs is needed at all: this Mac can't hear his voice itself, or one of his languages is Thai.
  var needsElevenLabs: Bool { mac?.capable != true || langs.contains("Thai") }

  /// The languages he ticked that this Mac can't hear: what ElevenLabs would hear.
  var hearsElsewhere: [String] {
    Self.languages.filter { langs.contains($0) && !Self.heardHere.contains($0) }
  }

  /// Whether the ElevenLabs part is answered: nothing is needed, or voice has its key.
  var elevenReady: Bool { !needsElevenLabs || voiceKeySet }

  /// A language's pill: ticking one is the whole answer, so it is taken at once.
  func toggle(_ language: String) {
    if langs.contains(language) { langs.remove(language) } else { langs.insert(language) }
  }

  /// "Set up ElevenLabs": their API keys page inside Life's window, then the field where he pastes his key.
  func setUpElevenLabs() async {
    flows["voice"] = Flow(lines: [
      FlowLine(text: "Sign in to ElevenLabs, or make an account", wait: "Waiting for you…") { [weak self] in
        guard let self else { return "" }
        await self.sheet.open(URL(string: "https://elevenlabs.io/app/settings/api-keys")!)
        return nil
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

  /// The sources setup offers, Google first and Gmail not at all (Google covers it).
  var sourceIntegrations: [Integration] {
    let all = supervisor.integrations.filter { $0.group == "sources" && $0.id != "source:gmail" }
    return all.filter { $0.id == "google" } + all.filter { $0.id != "google" }
  }

  /// The sources that need Full Disk Access, which macOS grants by hand in System Settings, and the rest.
  var permissionSources: [Integration] { sourceIntegrations.filter(\.needsFullDiskAccess) }
  var otherSources: [Integration] { sourceIntegrations.filter { !$0.needsFullDiskAccess } }

  /// The messaging integrations' names, in the list's order: what connects from his phone, after this.
  var messagingNames: [String] {
    supervisor.integrations.filter { $0.group == "messaging" }.map(\.name)
  }

  /// A source's tick: only while it is off; a row that is on shows ticked and stays.
  func toggle(_ integration: Integration) {
    guard integration.state == "off" else { return }
    if ticked.contains(integration.id) { ticked.remove(integration.id) } else { ticked.insert(integration.id) }
  }

  /// The ticked sources, as the integrations read now.
  var tickedSources: [Integration] { sourceIntegrations.filter { ticked.contains($0.id) } }

  /// Whether Full Disk Access is granted: a source that needs it works.
  var fullDiskAccess: Bool {
    supervisor.integrations.contains { $0.needsFullDiskAccess && $0.state == "working" }
  }

  /// The answer: what connecting would do, none while a ticked row connects or waits in System Settings, and what is
  /// left once nothing more can be done here.
  var sourcesAnswer: String? {
    let on = tickedSources
    if on.isEmpty { return "Skip for now" }
    if on.contains(where: { $0.state == "connecting" || $0.state == "waiting_on_user" }) { return nil }
    let fresh = on.filter { $0.state == "off" }.count
    if fresh > 0 { return "Connect \(fresh)" }
    let broken = on.filter { $0.state == "broken" }.count
    return broken > 0 ? "Continue, fix \(broken) later" : "Continue"
  }

  /// The answer "Connect": Google's consent first (it opens in his browser), then every other ticked row becomes a source
  /// the helper reads, and Life starts again on the settings that say so.
  func connect() async {
    var added: [String] = []
    for integration in tickedSources where integration.state == "off" {
      if integration.id == "google" {
        guard !email.isEmpty else {
          rowWhy["google"] = "Life needs your email address to sign in to Google."
          continue
        }
        let signedIn = await Helper.run(["connect-google", email])
        guard signedIn.code == 0 else {
          rowWhy["google"] = signedIn.err.trimmed
          continue
        }
        rowWhy["google"] = nil
        added.append("gmail")
      } else if integration.id.hasPrefix("source:") {
        added.append(String(integration.id.dropFirst("source:".count)))
      }
    }
    if !added.isEmpty {
      await writeSettings(["sources": sources + added.filter { !sources.contains($0) }])
      await supervisor.restart()
    }
    await refresh()
  }

  /// macOS hasn't granted Full Disk Access to what he ticked: System Settings opens beside the window, and the page says
  /// what to switch, then what macOS asks once it is on.
  private func askForFullDiskAccess() {
    let waiting = tickedSources.contains {
      $0.needsFullDiskAccess && ($0.state == "waiting_on_user" || $0.state == "broken")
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

  // MARK: - Step 6: how far back

  /// The range "How far back" would read from: the last year until he picks another, which is Life's own pick.
  var farPicked: Integration.HowFarBack.Choice? {
    guard let choices = aiIntegration?.howFarBack?.choices, !choices.isEmpty else { return nil }
    return choices.first { $0.from == far } ?? choices.dropFirst().first ?? choices[0]
  }

  /// The sources that already hold something, and what: the tile above the ranges.
  var holdingSources: [Integration] {
    supervisor.integrations.filter { $0.group == "sources" && $0.isOn && $0.holds != nil }
  }

  /// A range tapped: it shows chosen at once, and the answer names it.
  func select(far day: String) { far = day }

  /// "How far back" answered: the day he picked goes into the settings, which the night reads from there on.
  func read(from day: String) async {
    far = day
    await writeSettings(["backfillFrom": day])
    await supervisor.refresh()
    advance()
  }

  // MARK: - Step 7: the copy

  /// The cloud folders this Mac already has (`life backup folders`), the first one picked.
  func readFolders() async {
    let out = await Helper.run(["backup", "folders"]).out
    folders = (try? JSONSerialization.jsonObject(with: Data(out.utf8))) as? [String] ?? []
    if folder == nil { folder = folders.first }
  }

  /// "Back up here": the helper mints the key and prints it once; that key is the page's whole body until he saved it.
  func startBackup() async {
    guard let folder else { return }
    let made = await Helper.run(["backup", "start", folder])
    guard made.code == 0 else {
      backupWhy = made.err.trimmed.isEmpty ? "Life couldn't make its copy there." : made.err.trimmed
      return
    }
    backupWhy = nil
    backupKey = made.out.trimmed
    hasBackup = true
  }

  /// "I saved it": the key leaves the page, and the last step comes.
  func savedKey() {
    backupKey = nil
    advance()
  }

  /// A folder tapped: where the copy would go.
  func select(folder path: String) { folder = path }

  /// The cloud a copy would go to, by its first word: what may never read his key.
  var provider: String {
    guard let folder else { return "Life" }
    return Self.folderName(folder).components(separatedBy: " ").first ?? "Life"
  }

  /// A folder's name as he knows it, from the path the helper offers it by.
  static func folderName(_ path: String) -> String {
    if path.contains("Mobile Documents") { return "iCloud Drive" }
    if path.contains("GoogleDrive-") { return "Google Drive" }
    if path.contains("OneDrive") { return "OneDrive" }
    return (path as NSString).lastPathComponent
  }

  /// What a folder has free, for its card's line: the volume's own answer, as the Finder would write it.
  static func freeSpace(of path: String) -> String {
    let url = URL(filePath: path)
    let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    let formatter = ByteCountFormatter()
    formatter.countStyle = .file
    formatter.allowedUnits = [.useGB, .useTB]
    return formatter.string(fromByteCount: values?.volumeAvailableCapacityForImportantUsage ?? 0)
  }

  // MARK: - Step 8: his phone

  /// The phone step shown: the QR for a new phone, made again every 4.5 minutes because a code lasts 5, and whether Life
  /// was already paired when he came (then nothing closes this window).
  func enterPhone() async {
    pairedAtEntry = supervisor.info?.phonePaired == true
    phoneEntered = true
    paired = false
    while !Task.isCancelled {
      await makeLink()
      try? await Task.sleep(for: .seconds(270))
      if paired || Task.isCancelled { return }
    }
  }

  /// A fresh pairing link (`life pair --link`), its QR, and the code inside it that an assistant asks him for.
  private func makeLink() async {
    let out = await Helper.run(["pair", "--link"]).out.trimmed
    guard let link = URL(string: out) else { return }
    pairingCode =
      URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code" }?.value ?? ""
    qr = QR.image(out)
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
    // The AI's pick is a command of its own, run before the first line and again by that line's fix.
    if key == "ai", let args = aiCommand {
      let started = await Helper.run(args)
      guard started.code == 0 else {
        flow.why = started.err.trimmed.isEmpty ? "Life couldn't start on this Mac." : started.err.trimmed
        flow.running = false
        return
      }
      aiCommand = nil
      await supervisor.restart()
      await refresh()
    }
    while flow.at < flow.lines.count {
      let line = flow.lines[flow.at]
      if let why = await line.run() {
        flow.why = why.isEmpty ? line.why : why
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

/// One line of a flow: what it does, how long he may wait for it, and the one fix offered when it fails.
struct FlowLine {
  var text: String
  var wait = ""
  /// What to say when it fails without words of its own, and the one chip that runs it again.
  var why = ""
  var fix = ""
  /// Runs it: nil when it worked, else what kept it, in his words (empty for the line's own).
  var run: @MainActor () async -> String? = { nil }
}

/// A flow's progress: its lines in order, the one running, and, when one failed, his why until its fix runs it again.
@MainActor @Observable
final class Flow {
  var lines: [FlowLine]
  var at: Int
  var why: String?
  var running = false

  init(lines: [FlowLine], at: Int = 0) {
    self.lines = lines
    self.at = at
  }

  /// Whether every line has run: the flow's answer is there.
  var done: Bool { at >= lines.count }

  /// Whether the line now showing failed: the flow stopped on it.
  var failed: Bool { why != nil }
}

/// What this Mac is, read once for the first step: the machine's own words, and whether it can hear his voice itself (an
/// Apple chip, macOS 14, 16 GB of memory).
struct MacFacts {
  /// "MacBook Air · M2 · 16 GB · 212 GB free"
  let line: String
  let capable: Bool

  /// The machine (`system_profiler`), the macOS version and the home's free space: once, for the whole window.
  static func read() async -> MacFacts {
    struct Hardware: Decodable {
      struct Machine: Decodable {
        let chip_type: String?
        let machine_name: String?
        let physical_memory: String?
      }
      let SPHardwareDataType: [Machine]
    }
    let answered = await Shell.run(["/usr/sbin/system_profiler", "SPHardwareDataType", "-json"])
    let machine = (try? JSONDecoder().decode(Hardware.self, from: Data(answered.out.utf8)))?.SPHardwareDataType.first
    let chip = machine?.chip_type ?? ""
    // "Apple M2" is the chip he calls M2.
    let named = chip.replacingOccurrences(of: "Apple ", with: "")
    let memory = machine?.physical_memory ?? ""
    let free = gb(freeSpace())
    let line = [machine?.machine_name, named, memory, free].compactMap { $0 }.filter { !$0.isEmpty }
      .joined(separator: " · ")
    let gigabytes = Double(memory.prefix { $0.isNumber }) ?? 0
    return MacFacts(
      line: line + " free",
      capable: chip.hasPrefix("Apple") && ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 14
        && gigabytes >= 16)
  }

  private static func freeSpace() -> Int64 {
    let home = FileManager.default.homeDirectoryForCurrentUser
    let values = try? home.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    return values?.volumeAvailableCapacityForImportantUsage ?? 0
  }

  private static func gb(_ bytes: Int64) -> String {
    let formatter = ByteCountFormatter()
    formatter.countStyle = .file
    formatter.allowedUnits = [.useGB]
    return formatter.string(fromByteCount: bytes)
  }
}

/// A tool run on his Mac outside the helper (`claude`, its installer): the helper's PATH, none of Life's secrets, and its
/// own words back.
enum Shell {
  /// One command to its end, on the helper's PATH, so it finds what the helper finds.
  static func run(_ args: [String], input: String? = nil) async -> (code: Int32, out: String, err: String) {
    guard let process = start(args) else { return (-1, "", "That command couldn't run.") }
    let out = Pipe()
    let err = Pipe()
    process.standardOutput = out
    process.standardError = err
    let stdin = Pipe()
    if input != nil { process.standardInput = stdin }
    do { try process.run() } catch { return (-1, "", error.localizedDescription) }
    if let input {
      stdin.fileHandleForWriting.write(Data(input.utf8))
      try? stdin.fileHandleForWriting.close()
    }
    async let o = Task.detached { out.fileHandleForReading.readDataToEndOfFile() }.value
    async let e = Task.detached { err.fileHandleForReading.readDataToEndOfFile() }.value
    let (od, ed) = await (o, e)
    process.waitUntilExit()
    return (process.terminationStatus, String(decoding: od, as: UTF8.self), String(decoding: ed, as: UTF8.self))
  }

  /// A command left running (a sign-in that ends when he has signed in).
  static func spawn(_ args: [String]) -> Process? {
    guard let process = start(args) else { return nil }
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    do {
      try process.run()
      return process
    } catch {
      return nil
    }
  }

  /// Whether Claude Code is signed in (`claude auth status --json`): its own `loggedIn`.
  static func claudeSignedIn() async -> Bool {
    let out = await run(["claude", "auth", "status", "--json"]).out
    struct Status: Decodable { let loggedIn: Bool? }
    return (try? JSONDecoder().decode(Status.self, from: Data(out.utf8)))?.loggedIn == true
  }

  /// A process for `args`: an absolute path runs itself, anything else through `/usr/bin/env`, so the PATH finds it.
  private static func start(_ args: [String]) -> Process? {
    guard let first = args.first else { return nil }
    let process = Process()
    if first.hasPrefix("/") {
      process.executableURL = URL(filePath: first)
      process.arguments = Array(args.dropFirst())
    } else {
      process.executableURL = URL(filePath: "/usr/bin/env")
      process.arguments = args
    }
    process.environment = ProcessInfo.processInfo.environment.merging(["PATH": Helper.path]) { _, path in path }
    return process
  }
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
