import AppKit
import LifeAppCore
import LifeAppWire

/// Steps 5 and 6, what Life reads: the sources and messaging apps setup offers, his ticks, Google's sign-in and Full
/// Disk Access. Their state lives on `Setup` (`SetupWindow.swift`).
extension Setup {
  /// The sources setup offers (`isHiddenInSetup` is the server's), Google first.
  var sourceIntegrations: [Integration] {
    let all = supervisor.integrations.filter { $0.group == .sources && $0.isHiddenInSetup != true }
    return all.filter { $0.id == "google" } + all.filter { $0.id != "google" }
  }

  /// The messaging integrations setup offers on this Mac, WhatsApp first.
  var messagingIntegrations: [Integration] {
    let all = supervisor.integrations.filter { $0.group == .messaging }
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
    guard await addSources(["whatsapp"]) else { return }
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

  /// A source's tick: toggles while off, and lets the user untick an unfinished source (`.connecting` / `.waitingOnUser`)
  /// so a skipped permission or empty local store never traps Step 5.
  func toggle(_ integration: Integration) {
    if integration.state == .off {
      if ticked.contains(integration.id) { ticked.remove(integration.id) } else { ticked.insert(integration.id) }
      if integration.id == "google", ticked.contains("google"), googleEmail.isEmpty { googleEmail = email }
      return
    }
    guard integration.state == .connecting || integration.state == .waitingOnUser,
      integration.id.hasPrefix("source:")
    else { return }
    ticked.remove(integration.id)
    let name = String(integration.id.dropFirst("source:".count))
    Task { await disableSource(name) }
  }

  private func disableSource(_ name: String) async {
    await readSettings(refreshVoice: false)
    guard sources.contains(name) else { return }
    if await writeSettings(["sources": sources.filter { $0 != name }]) {
      await supervisor.restart()
      await refresh()
    }
  }

  /// The ticked sources, as the integrations read now.
  var tickedSources: [Integration] { sourceIntegrations.filter { ticked.contains($0.id) || $0.isOn } }

  /// Whether any ticked row is still off and needs connecting before advancing.
  var hasFreshTickedSources: Bool { tickedSources.contains { $0.state == .off } }

  /// Whether Full Disk Access is granted: the server's own answer, the permission requirement's `done`.
  var fullDiskAccess: Bool {
    supervisor.integrations.contains { $0.fullDiskAccessRequirement?.done == true }
  }

  /// The answer: connects newly ticked sources, or advances even when some sources are still connecting or waiting on
  /// System Settings so Step 5 never dead-ends.
  var sourcesAnswer: String? {
    let on = tickedSources
    if on.isEmpty { return "Skip for now" }
    let fresh = on.filter { $0.state == .off }.count
    if fresh > 0 { return "Connect \(fresh)" }
    let pending = on.filter { $0.state == .broken || $0.state == .connecting || $0.state == .waitingOnUser }.count
    return pending > 0 ? "Continue, finish \(pending) later" : "Continue"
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
    var googleConnected = false
    for integration in tickedSources where integration.state == .off {
      if integration.id == "google" {
        let address = googleEmail.trimmed
        guard address.contains("@") else {
          rowWhy["google"] = "Enter your Google email address to sign in."
          continue
        }
        let signedIn = await Helper.run(["connect-google", address])
        guard signedIn.code == 0 else {
          rowWhy["google"] = signedIn.err.trimmed
          continue
        }
        rowWhy["google"] = nil
        // `connect-google` already enabled gmail, appointmentsCalendar and todoList; restart picks them up.
        googleConnected = true
      } else if integration.id.hasPrefix("source:") {
        added.append(String(integration.id.dropFirst("source:".count)))
      }
    }
    // One write: Photos and the day its describing starts land together or not at all.
    await addSources(
      added,
      with: added.contains("photos") && !hasDescribePhotos
        ? ["describePhotos": ["from": Self.localToday()]] : [:]
    )
    if !added.isEmpty || googleConnected {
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
  func askForFullDiskAccess() {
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
}

/// iMessage automation on step 6 (`life imessage-automation`): what its live test proved on this Mac, and his check.
enum AutomationCheck: Equatable {
  /// One act the live test tried: proven, or why not.
  struct Act: Decodable, Equatable {
    let act: String
    let why: String?
  }

  case unread
  /// What is proven on this macOS (none yet), and whether a proof of an older macOS waits on a new check.
  case proven([String], isStale: Bool)
  case checking
  /// Accessibility was off: its pane opened on this Mac.
  case askedAccessibility
  case checked([Act])
  case failed(String)
}

extension Setup {
  /// Whether iMessage is one of the sources: only then is there anything to automate.
  var readsImessage: Bool {
    supervisor.integrations.contains { $0.id == "source:imessage" && $0.isOn }
  }

  /// What the live test proved on this macOS, read from the helper.
  func readAutomation() async {
    struct Read: Decodable {
      let acts: [String]
      let isStale: Bool
    }
    let out = await Helper.run(["imessage-automation"]).out
    guard let read = try? JSONDecoder().decode(Read.self, from: Data(out.utf8)) else { return }
    automation = .proven(read.acts, isStale: read.isStale)
  }

  /// His tap: Accessibility shown first while it is off, else the live test in his chat with himself, each act's
  /// outcome read back. It sends one message to himself and unsends it: his tap is what sends it.
  func checkAutomation() async {
    struct Outcome: Decodable {
      let accessibility: String?
      let proof: [AutomationCheck.Act]?
    }
    automation = .checking
    let done = await Helper.run(["imessage-automation", "check"])
    guard done.code == 0,
      let outcome = try? JSONDecoder().decode(Outcome.self, from: Data(done.out.utf8))
    else {
      let why = done.err.trimmed
      automation = .failed(why.isEmpty ? "Messages didn't answer. Try again in a moment." : why)
      return
    }
    automation = outcome.proof.map { .checked($0) } ?? .askedAccessibility
  }

  /// His off: no act runs until he checks again; the test's rows still stay out of memory.
  func turnAutomationOff() async {
    _ = await Helper.run(["imessage-automation", "off"])
    await readAutomation()
  }
}
