import AppKit
import LifeAppWire
import SwiftUI

/// Step 1, this Mac: what it is, whether it can hear his voice itself, and the answer that starts Life.
struct ComputerStep: View {
  let setup: Setup

  var body: some View {
    SetupPage(setup: setup, answer: "Start", act: { setup.begin() }) {
      Part(at: 0) { Mark() }
      Part(at: 1) { Question("Welcome to Life") }
      Part(at: 2) {
        Lead("Life keeps your memory on this Mac. Nothing of yours goes anywhere you don’t choose.")
      }
      Part(at: 3) {
        Tile {
          LabeledValue(value: setup.mac?.line ?? "Reading this Mac…") { Text("This Mac") }
          if let mac = setup.mac {
            Sentence(
              mac.capable
                ? "It can hear your voice itself."
                : "Your voice will be heard by ElevenLabs: this Mac can’t do it itself yet.")
          }
        }
      }
    }
  }
}

/// Step 2, him: his name, email and optional phone, read from this Mac where it can.
struct YouStep: View {
  @Bindable var setup: Setup

  var body: some View {
    SetupPage(
      setup: setup,
      answer: setup.name.trimmed.isEmpty || setup.hasInvalidPhone ? nil : "That’s me",
      act: { setup.advance() }
    ) {
      Part(at: 0) { Question("Is this you?") }
      Part(at: 1) { Lead("Read from this Mac. Life calls you by your first name.") }
      Part(at: 2) { Field(label: "Name", text: $setup.name) }
      Part(at: 3) { Field(label: "Email", text: $setup.email) }
      Part(at: 4) { Field(label: "Phone (optional, e.g. +33612345678)", text: $setup.phone) }
      if setup.hasInvalidPhone {
        Part(at: 5) {
          Text("Use international format, like +33612345678, or leave blank.")
            .font(Brand.sans(13.5))
            .foregroundStyle(Brand.flag)
        }
      }
      Part(at: 6) {
        PrivacyLine(
          "Life uses your name and phone to know which messages are yours. The email is where your phone’s invite goes."
        )
      }
    }
  }
}

/// Step 3, how Life thinks: three cards that each say where his words go, then the lines that make the choice real.
struct AIStep: View {
  let setup: Setup

  var body: some View {
    SetupPage(setup: setup, answer: setup.flows["ai"]?.done == true ? "Continue" : nil, act: { setup.advance() }) {
      Part(at: 0) { Question("Which AI should Life think with?") }
      Part(at: 1) {
        Lead(
          "Life sends it your words to understand them, on your own account. You can switch later by asking Life.")
      }
      Part(at: 2) { cards }
      if let flow = setup.flows["ai"] {
        Part(at: 3) {
          Tile { FlowLinesView(flow: flow) { Task { await setup.runFlow("ai") } } }
        }
      }
      if let ai = setup.ai, ai != .claude {
        Part(at: 4) {
          PrivacyLine(
            "OpenRouter keeps no copy, and Life only uses providers that promise to keep nothing (zero data retention). Life caps your key at $20; change it on OpenRouter any time."
          )
        }
      }
    }
  }

  /// The three answers, dimmed and taking no tap while the flow starts the one already picked.
  private var cards: some View {
    let running = setup.flows["ai"]?.running == true
    return VStack(spacing: 8) {
      ForEach(AIPick.allCases) { pick in
        OptionCard(
          title: pick.name, small: pick.line, fig: pick.fig.isEmpty ? nil : pick.fig,
          figSmall: pick.figSmall, chosen: setup.ai == pick
        ) {
          Task { await setup.pick(pick) }
        }
      }
    }
    .disabled(running)
    .opacity(running ? 0.5 : 1)
  }
}

/// Step 4, his languages: the pills, then — only when this Mac can't do it alone — what ElevenLabs takes and its key.
struct LangsStep: View {
  @Bindable var setup: Setup

  var body: some View {
    SetupPage(
      setup: setup,
      answer: setup.isStartingVoice ? nil : (setup.languageMode == "local" || setup.voiceKeySet ? "Continue" : nil),
      act: { Task { await setup.startVoice() } }
    ) {
      Part(at: 0) { Question("Which languages are spoken around you?") }
      Part(at: 1) { Lead("So Life hears your day right. Tick every one, even the occasional.") }
      Part(at: 2) {
        WrapLayout(spacing: 8) {
          ForEach(Setup.languages, id: \.self) { language in
            LanguagePill(language: language, on: setup.langs.contains(language)) { setup.toggle(language) }
          }
        }
      }
      Part(at: 3) { eleven }
    }
  }

  /// What hears his voice: this Mac alone (no ElevenLabs key needed), ElevenLabs for Thai (`speech`), or ElevenLabs
  /// whole when this Mac can't hear speech itself or Other is ticked (`scribe`).
  @ViewBuilder private var eleven: some View {
    let elsewhere = setup.hearsElsewhere.joined(separator: ", ")
    let local = setup.languageMode == "local"
    let scribeAll = setup.languageMode == "scribe"
    Tile {
      if local {
        Sentence("All heard on this Mac.")
      } else if !scribeAll {
        Sentence(
          Text(elsewhere).font(Brand.sans(15, 650))
            + Text(" is heard by ElevenLabs; the rest on this Mac."))
      } else if setup.mac?.capable == true {
        Sentence("ElevenLabs hears your voice because Other languages are outside local speech.")
      } else {
        Sentence("ElevenLabs hears your voice for this Mac.")
      }
      if local {
        if setup.isStartingVoice {
          HStack(spacing: 8) {
            Spinner()
            Text("Starting voice…").font(Brand.sans(13.5)).foregroundStyle(Brand.muted)
          }
        } else {
          Chip(words: "Skip — I don't have a pendant") { setup.advance() }
        }
      } else {
        LabeledValue(value: "$0.20 an hour heard") { Text("Paid to ElevenLabs") }
        elevenKey
      }
      PrivacyLine(
        local
          ? "Your pendant's words are heard on this Mac. Nothing leaves it."
          : !scribeAll
            ? "Only the parts in \(elsewhere) go to ElevenLabs, on your account. A few hours a month are free."
            : "Only your recordings go to ElevenLabs, on your account. A few hours a month are free.")
    }
  }

  @ViewBuilder private var elevenKey: some View {
    if setup.voiceKeySet {
      FlowLinesView(flow: setup.elevenDone) {}
    } else if let flow = setup.flows["voice"] {
      FlowLinesView(flow: flow) { Task { await setup.runFlow("voice") } }
      if flow.done {
        OpenedInBrowser(page: Setup.elevenLabsKeys)
        keyField
      }
    } else {
      HStack(spacing: 10) {
        Chip(words: "Set up ElevenLabs") { Task { await setup.setUpElevenLabs() } }
        Chip(words: "Skip for now") { setup.advance() }
      }
    }
  }

  /// The field the key goes in, and the chip that keeps it: their page makes it, he pastes it here.
  private var keyField: some View {
    VStack(alignment: .leading, spacing: 8) {
      Field(label: "Paste your key here", text: $setup.elevenKey, secure: true)
      HStack(spacing: 10) {
        Chip(words: "Save") { Task { await setup.saveElevenLabsKey() } }
        Chip(words: "Skip for now") { setup.advance() }
        if let why = setup.elevenWhy {
          Text(why).font(Brand.sans(13.5)).foregroundStyle(Brand.flag)
        }
      }
    }
  }
}

/// Step 5, what Life reads: one permission opens most of it, so it is asked once and what needs it is grouped apart from
/// what only needs a sign-in.
struct SourcesStep: View {
  @Bindable var setup: Setup

  var body: some View {
    SetupPage(setup: setup, answer: setup.sourcesAnswer, act: { Task { await setup.connectOrAdvance() } }) {
      Part(at: 0) { Question("What should Life read?") }
      Part(at: 1) {
        Lead("The more it reads, the more it can answer. Tick what you want; add the rest any time.")
      }
      if setup.permissionSources.isEmpty {
        Part(at: 2) { rows(setup.otherSources) }
      } else {
        Part(at: 2) { GroupHeading(words: "One permission opens these", note: "Full Disk Access, in System Settings") }
        Part(at: 3) { rows(setup.permissionSources) }
        Part(at: 4) { GroupHeading(words: "And these") }
        Part(at: 5) { rows(setup.otherSources) }
      }
      if setup.isGoogleConnected {
        Part(at: 6) {
          Tile {
            Field(label: "Add another Google account", text: $setup.extraGoogle)
            Chip(words: "Connect account") { Task { await setup.connectAnotherGoogle() } }
          }
        }
      } else if setup.ticked.contains("google") {
        Part(at: 6) {
          Tile {
            Field(label: "Google email address", text: $setup.googleEmail)
          }
        }
      }
      if !setup.say.isEmpty {
        Part(at: 7) {
          VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(setup.say.enumerated()), id: \.offset) { _, words in Sentence(words) }
          }
        }
      }
    }
  }

  /// One group of sources, a row each: what it is good for, what leaves, and where it stands.
  private func rows(_ list: [Integration]) -> some View {
    VStack(spacing: 18) {
      ForEach(list) { integration in
        SourceRow(
          integration: integration,
          ticked: setup.ticked.contains(integration.id) || integration.isOn,
          why: setup.rowWhy[integration.id],
          act: { setup.toggle(integration) },
          fix: { setup.openFullDiskAccess() })
      }
    }
  }
}

/// Step 6, messaging apps on this Mac: WhatsApp reader (Full Disk Access) + optional send-bridge QR, plus Telegram,
/// LINE, Instagram, Messenger and LinkedIn signed in locally on this Mac.
struct MessagingStep: View {
  let setup: Setup

  var body: some View {
    SetupPage(
      setup: setup,
      answer: setup.hasEnabledMessaging ? "Continue" : "Skip for now",
      act: { setup.advance() }
    ) {
      Part(at: 0) { Question("Any messaging apps?") }
      Part(at: 1) {
        Lead("Connect what you use right here on this Mac. You can add or reconnect any app later from the menu bar.")
      }
      Part(at: 2) {
        VStack(spacing: 18) {
          ForEach(setup.messagingIntegrations) { integration in
            messagingRow(integration)
          }
        }
      }
      if setup.readsImessage {
        Part(at: 3) { MessagesAutomationTile(setup: setup) }
      }
      if let why = setup.saveWhy {
        Part(at: 4) { Text(why).font(Brand.sans(13.5)).foregroundStyle(Brand.flag) }
      }
      if !setup.say.isEmpty {
        Part(at: 5) {
          VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(setup.say.enumerated()), id: \.offset) { _, words in Sentence(words) }
          }
        }
      }
    }
  }

  @ViewBuilder private func messagingRow(_ integration: Integration) -> some View {
    if integration.needsFullDiskAccess {
      // WhatsApp: reading comes from the Mac app under Full Disk Access; bridge QR pairing is optional for sending.
      HStack(alignment: .top, spacing: 14) {
        Integration.icon(integration.icon, size: 32)
        VStack(alignment: .leading, spacing: 4) {
          HStack(spacing: 8) {
            Text(integration.name).font(Brand.sans(16, 650))
            if integration.isOn, !integration.isMissingFullDiskAccess {
              Text(integration.bridgeLinked == true ? "✓ Reading & sending" : "✓ Reading")
                .font(Brand.sans(12.5, 600))
                .foregroundStyle(Brand.ok)
            }
          }
          Text(
            "Reads from WhatsApp on this Mac under Full Disk Access. Optional QR link lets Life send approved drafts."
          )
          .font(Brand.sans(13.5))
          .foregroundStyle(Brand.muted)
          if integration.state == .broken || integration.state == .waitingOnUser, let why = integration.why {
            Text(why).font(Brand.sans(13.5)).foregroundStyle(Brand.flag)
          } else {
            PrivacyLine(integration.privacy)
          }
        }
        Spacer(minLength: 10)
        whatsAppControl(integration).padding(.top, 4)
      }
    } else {
      HStack(alignment: .top, spacing: 14) {
        Integration.icon(integration.icon, size: 32)
        VStack(alignment: .leading, spacing: 4) {
          Text(integration.name).font(Brand.sans(16, 650))
          Text(Self.methodNote(for: integration))
            .font(Brand.sans(13.5))
            .foregroundStyle(Brand.muted)
          if integration.state == .broken || integration.state == .waitingOnUser, let why = integration.why {
            Text(why).font(Brand.sans(13.5)).foregroundStyle(Brand.flag)
          } else {
            PrivacyLine(integration.privacy)
          }
        }
        Spacer(minLength: 10)
        bridgeControl(integration).padding(.top, 4)
      }
    }
  }

  @ViewBuilder private func whatsAppControl(_ integration: Integration) -> some View {
    if integration.isMissingFullDiskAccess {
      Chip(words: "Open System Settings", small: true) { setup.openFullDiskAccess() }
    } else if integration.state == .connecting {
      Spinner()
    } else if !integration.isOn {
      Chip(words: "Enable", small: true) { Task { await setup.enableWhatsAppReader() } }
    } else if integration.bridgeLinked == true {
      Text("✓").font(Brand.sans(13.5, 650)).foregroundStyle(Brand.ok)
    } else {
      Chip(
        words: integration.needsSignIn == true ? "Sign back in" : "Link QR to send",
        small: true
      ) {
        setup.openNetworkSignIn(integration)
      }
    }
  }

  private static func methodNote(for integration: Integration) -> String {
    switch integration.network {
    case "telegram":
      "Uses your Telegram API keys and a QR code (or phone number)."
    case "line":
      "Sign in with your LINE email, password, and phone PIN."
    case "instagram", "messenger", "linkedin":
      "Signs in through a private window on this Mac, with your password or a code."
    default:
      "Connects locally through a bridge on this Mac."
    }
  }

  @ViewBuilder private func bridgeControl(_ integration: Integration) -> some View {
    switch integration.state {
    case .working:
      Text("✓").font(Brand.sans(13.5, 650)).foregroundStyle(Brand.ok)
    case .connecting:
      if integration.bridgeLinked == true {
        Text("✓").font(Brand.sans(13.5, 650)).foregroundStyle(Brand.ok)
      } else {
        Spinner()
      }
    case .broken, .waitingOnUser:
      if integration.needsSignIn == true {
        Chip(words: "Sign back in", small: true) { setup.openNetworkSignIn(integration) }
      } else {
        Text("!").font(Brand.sans(13.5, 650)).foregroundStyle(Brand.flag)
      }
    case .off:
      Chip(words: "Connect", small: true) { setup.openNetworkSignIn(integration) }
    }
  }
}

/// Under the iMessage source: "Let Life react, reply and edit in Messages". Accessibility first (its pane opens on this
/// Mac), Automation (Life → Messages, macOS asks at the check's first message), then the live test with a check per act.
struct MessagesAutomationTile: View {
  let setup: Setup
  @Environment(\.accessibilityReduceMotion) private var still

  /// Each act the live test proves, in his words.
  private static let allActs: [(id: String, words: String)] = [
    ("reaction", "React"), ("reply", "Reply"), ("edit", "Edit"), ("unsend", "Unsend"), ("read", "Mark read"),
    ("typing", "See typing"),
  ]

  var body: some View {
    Tile {
      HStack(alignment: .top, spacing: 14) {
        VStack(alignment: .leading, spacing: 4) {
          Text("Let Life react, reply and edit in Messages").font(Brand.sans(16, 650))
          Text(
            "Life uses Messages on this Mac to react, reply, edit and mark read when you tap. Nothing leaves your Mac except what you send."
          )
          .font(Brand.sans(13.5))
          .foregroundStyle(Brand.muted)
          .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 10)
        control.padding(.top, 2)
      }
      outcome
      PrivacyLine("The check sends one message to yourself in Messages, then unsends it.")
    }
    .animation(still ? .easeOut(duration: 0.2) : .smooth(duration: 0.35), value: setup.automation)
    .task { await setup.readAutomation() }
  }

  /// A check, its spinner while it runs, a tick once every act passed; and his off while any act is on.
  @ViewBuilder private var control: some View {
    HStack(spacing: 8) {
      checkControl
      if isOn {
        Chip(words: "Turn off", small: true) { Task { await setup.turnAutomationOff() } }
      }
    }
  }

  /// Whether any act is on now: proven on this macOS, or just passed.
  private var isOn: Bool {
    switch setup.automation {
    case .proven(let acts, false): !acts.isEmpty
    case .checked(let proof): proof.contains { $0.why == nil }
    default: false
    }
  }

  @ViewBuilder private var checkControl: some View {
    switch setup.automation {
    case .unread, .checking:
      Spinner()
    case .proven(let acts, _) where acts.count == Self.allActs.count:
      Text("✓").font(Brand.sans(13.5, 650)).foregroundStyle(Brand.ok)
    case .checked(let proof) where proof.allSatisfy({ $0.why == nil }):
      Text("✓").font(Brand.sans(13.5, 650)).foregroundStyle(Brand.ok)
    case .proven(let acts, let isStale):
      Chip(words: isStale || !acts.isEmpty ? "Check again" : "Check now", small: true) { check() }
    case .askedAccessibility, .checked, .failed:
      Chip(words: "Check again", small: true) { check() }
    }
  }

  /// What the check found, or what waits on him: one line, or a check per act.
  @ViewBuilder private var outcome: some View {
    switch setup.automation {
    case .unread:
      EmptyView()
    case .proven(let acts, false) where acts.isEmpty:
      EmptyView()
    case .proven(_, true):
      Text("macOS changed since the last check. Until you check again, Life only sends texts and files.")
        .font(Brand.sans(13.5)).foregroundStyle(Brand.flag)
    case .checking:
      Text("Checking in your chat with yourself. Keep Messages in the background.")
        .font(Brand.sans(13.5)).foregroundStyle(Brand.muted)
        .transition(.opacity)
    case .askedAccessibility:
      Text("System Settings opened beside this window. Switch Life on under Accessibility, then check again.")
        .font(Brand.sans(13.5)).foregroundStyle(Brand.flag)
        .transition(.opacity)
    case .failed(let why):
      Text(why).font(Brand.sans(13.5)).foregroundStyle(Brand.flag).transition(.opacity)
    case .proven(let acts, false):
      actRows(Self.allActs.map { ($0.words, acts.contains($0.id) ? nil : "Not checked yet") })
    case .checked(let proof):
      actRows(
        Self.allActs.map { act in
          (act.words, proof.first { $0.act == act.id }.map { $0.why } ?? "Not checked")
        })
    }
  }

  /// A check per act: a tick, or why not in plain words.
  private func actRows(_ rows: [(words: String, why: String?)]) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      ForEach(rows, id: \.words) { row in
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(row.why == nil ? "✓" : "·")
            .font(Brand.sans(13.5, 650))
            .foregroundStyle(row.why == nil ? Brand.ok : Brand.muted)
            .frame(width: 12)
          Text(row.words).font(Brand.sans(13.5, 600))
          if let why = row.why {
            Text(why).font(Brand.sans(12.5)).foregroundStyle(Brand.muted).lineLimit(2)
          }
        }
      }
    }
    .transition(.opacity)
  }

  private func check() { Task { await setup.checkAutomation() } }
}

/// Step 7, how far back: what his sources already hold, one range priced in nights and dollars, and his pick as the OK.
struct FarStep: View {
  let setup: Setup

  var body: some View {
    SetupPage(setup: setup, answer: answer, act: { read() }) {
      Part(at: 0) { Question("How far back should Life read?") }
      if !setup.hasEnabledSources {
        Part(at: 1) {
          Lead("No sources connected yet. Life starts from today, and you can add sources any time.")
        }
      } else {
        Part(at: 1) { Lead("Life reads in the background, newest first. You can use it from tonight.") }
        if let far = setup.aiIntegration?.howFarBack {
          Part(at: 2) {
            if !setup.holdingSources.isEmpty {
              Tile {
                ForEach(setup.holdingSources) { integration in
                  LabeledValue(value: integration.holds ?? "") {
                    HStack(spacing: 8) {
                      Integration.icon(integration.icon, size: 20)
                      Text(integration.name)
                    }
                  }
                }
              }
            }
          }
          Part(at: 3) { ranges(far) }
          Part(at: 4) {
            PrivacyLine(
              "Read by \(setup.aiIntegration?.name ?? "the AI you chose"), on your account. Your pick is your OK: Life never asks again for this."
            )
          }
          if let why = setup.saveWhy {
            Part(at: 5) { Text(why).font(Brand.sans(13.5)).foregroundStyle(Brand.flag) }
          }
        } else {
          Part(at: 2) {
            HStack(spacing: 10) {
              Spinner()
              Text("Reading what your sources hold…").font(Brand.sans(13.5)).foregroundStyle(Brand.muted)
            }
          }
        }
      }
    }
  }

  /// The three ranges, priced by the helper: Life's pick comes from the server (`choice.pick`).
  private func ranges(_ far: Integration.HowFarBack) -> some View {
    VStack(spacing: 8) {
      ForEach(far.choices) { choice in
        OptionCard(
          title: choice.label,
          small: choice.hours < 8 ? "ready tonight" : "about \(Int(choice.hours.rounded())) hours",
          fig: choice.usd.map { "about $\(Int($0.rounded()))" } ?? "On your Claude plan",
          pick: choice.pick == true,
          chosen: setup.farPicked?.from == choice.from
        ) { setup.select(far: choice.from) }
      }
    }
  }

  /// The answer names the range he picked, or Continue when no sources are turned on yet.
  private var answer: String? {
    if !setup.hasEnabledSources { return "Continue" }
    guard let choices = setup.aiIntegration?.howFarBack?.choices, let chosen = setup.farPicked,
      let at = choices.firstIndex(where: { $0.from == chosen.from }),
      Setup.farAnswers.indices.contains(at)
    else { return nil }
    return Setup.farAnswers[at]
  }

  private func read() {
    if !setup.hasEnabledSources {
      setup.advance()
      return
    }
    guard let from = setup.farPicked?.from else { return }
    Task { await setup.read(from: from) }
  }
}

/// Step 8, the copy: the cloud folder it goes to, then the recovery key shown once and never again.
struct BackupStep: View {
  let setup: Setup

  var body: some View {
    if let key = setup.backupKey {
      saved(key)
    } else {
      choice
    }
  }

  /// Where the copy goes: the cloud folders this Mac already has, and what macOS may ask on the first night.
  private var choice: some View {
    SetupPage(
      setup: setup, answer: setup.folders.isEmpty ? "Skip for now" : "Back up here",
      act: { start() }
    ) {
      Part(at: 0) { Question("Where should Life keep a copy?") }
      Part(at: 1) { Lead("Every night, encrypted, so a lost Mac loses nothing.") }
      if setup.folders.isEmpty {
        Part(at: 2) { Sentence("No iCloud Drive, Google Drive or OneDrive on this Mac yet.") }
      } else {
        Part(at: 2) { folders }
        Part(at: 3) {
          Tile {
            if setup.fullDiskAccess {
              Sentence("Nothing to allow: Full Disk Access covers it.")
            } else {
              Sentence("macOS may ask once to let Life use \(name). Choose Allow.")
            }
          }
        }
        Part(at: 4) { Chip(words: "Skip for now") { setup.advance() } }
        Part(at: 5) { PrivacyLine("Only a locked copy goes there. Its key stays with you.") }
      }
      if let why = setup.backupWhy {
        Part(at: 6) { Text(why).font(Brand.sans(13.5)).foregroundStyle(Brand.flag) }
      }
    }
    .task { await setup.readFolders() }
  }

  private var folders: some View {
    VStack(spacing: 8) {
      ForEach(setup.folders) { folder in
        OptionCard(
          title: folder.name,
          small: folder.free.map { "Found on this Mac, \($0) free" } ?? "Found on this Mac",
          chosen: setup.folder?.path == folder.path
        ) { setup.select(folder: folder) }
      }
    }
  }

  /// The key, once: what he copies, and the one sentence saying nobody else can open the copy.
  private func saved(_ key: String) -> some View {
    SetupPage(setup: setup, answer: "I saved it", act: { setup.savedKey() }) {
      Part(at: 0) { Question("Keep this key somewhere safe") }
      Part(at: 1) { Lead("It opens your backup if this Mac is lost. It is shown only now.") }
      Part(at: 2) { KeyBlock(key: key) }
      Part(at: 3) {
        HStack {
          Spacer()
          Chip(words: "Copy") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(key, forType: .string)
          }
          Spacer()
        }
      }
      Part(at: 4) {
        PrivacyLine("Without this key nobody can read the copy: not \(setup.provider), not Life’s developer.")
      }
    }
  }

  /// The cloud's own name, for the two sentences that name it.
  private var name: String {
    setup.folder?.name ?? "this folder"
  }

  private func start() {
    guard !setup.folders.isEmpty else {
      setup.advance()
      return
    }
    Task { await setup.startBackup() }
  }
}

/// Step 9, his phone: the invite as it lands (on first setup), the live QR code (auto-shown for 5 minutes), and the
/// window's own end when the phone pairs.
struct PhoneStep: View {
  let setup: Setup

  var body: some View {
    SetupPage(setup: setup, answer: nil, act: {}) {
      Part(at: 0) {
        Question(
          setup.paired
            ? "Your phone is in"
            : setup.pairedAtEntry ? "Pair another iPhone" : "Now your iPhone")
      }
      Part(at: 1) {
        Lead(
          setup.paired
            ? "Life goes on from there. This window closes."
            : setup.pairedAtEntry
              ? "Open Life on your iPhone and point it at this code."
              : "Everything else happens on your phone, with Life.")
      }
      Part(at: 2) {
        if setup.pairedAtEntry {
          scan
        } else {
          HStack(alignment: .top, spacing: 16) {
            invite
            scan
          }
        }
      }
    }
    .onAppear { setup.enterPhone() }
    .onDisappear { setup.hideCode() }
  }

  /// The mail he was sent, and where it is: one column, as it arrives.
  private var invite: some View {
    let target = setup.email.trimmed
    let line =
      target.isEmpty
      ? "Open the TestFlight invite in your email"
      : "Open the TestFlight invite sent to \(target)"
    return VStack(alignment: .leading, spacing: 10) {
      NumberedStep(n: 1, words: line)
      MailMock()
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// The QR the phone scans (auto-shown for 5 minutes), the code an assistant asks for, and the wait; a tick once the
  /// phone is in.
  private var scan: some View {
    VStack(alignment: .leading, spacing: 10) {
      if !setup.pairedAtEntry {
        NumberedStep(n: 2, words: "Then open Life and scan this")
      }
      if setup.paired {
        Text("✓ Paired").font(Brand.sans(15)).foregroundStyle(Brand.ok)
          .frame(maxWidth: .infinity)
          .padding(.top, 60)
      } else {
        if let qr = setup.qr {
          QRCode(image: qr).frame(maxWidth: .infinity)
        } else if setup.loadingCode {
          HStack(spacing: 10) {
            Spinner()
            Text("Preparing pairing code…").font(Brand.sans(13.5)).foregroundStyle(Brand.muted)
          }
          .frame(maxWidth: .infinity)
          .padding(.vertical, 48)
        } else {
          VStack(spacing: 10) {
            if let why = setup.pairingWhy {
              Text(why).font(Brand.sans(13)).foregroundStyle(Brand.flag)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            } else if setup.codeExpired {
              Text("Code expired after 5 minutes.").font(Brand.sans(13)).foregroundStyle(Brand.muted)
            }
            Chip(words: setup.codeExpired ? "Show a new code" : "Show the code") { setup.showCode() }
          }
          .frame(maxWidth: .infinity)
          .padding(.vertical, 32)
        }
        if setup.qr != nil {
          HStack(spacing: 10) {
            Spinner()
            Text("Waiting for your phone…").font(Brand.sans(13.5)).foregroundStyle(Brand.muted)
          }
          .frame(maxWidth: .infinity, alignment: setup.pairedAtEntry ? .center : .leading)
        }
        if !setup.pairingCode.isEmpty { code }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// The code an assistant asks for, under the QR: the link's own, in the face Life keeps for figures.
  private var code: some View {
    (Text("Connecting ChatGPT or Claude? Type ").font(Brand.sans(13)).foregroundColor(Brand.muted)
      + Text(setup.pairingCode).font(Brand.mono(13)).foregroundColor(Brand.fg))
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}
