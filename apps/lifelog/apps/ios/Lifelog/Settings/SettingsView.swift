import Incidents
import Library
import LifeConnector
import OwnerSettings
import PendantProtocol
import ServerAPI
import SwiftUI

/// Settings, a page of Profile, in the order of what breaks the app: what needs him, what this phone allows, the
/// agents, sending, dictation, the Pendant, Ask Life, appearance, help. Profile holds the connections, Spending, the
/// vocabulary, the apps and his data. Its pages (Light guide, a connection's, Diagnostics, Live logs) push in Profile's
/// stack. Drawn only with `Row` and `RowGroup`.
struct SettingsView: View {
    let permissions: PermissionsStore

    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var capture
    @Environment(AppleHealthReader.self) private var appleHealth
    @Environment(LifeStore.self) private var life
    @Environment(\.openURL) private var openURL
    @Bindable private var settings = Settings.shared
    @State private var page: Connection?
    @State private var isDiagnosticsOpen = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            needsYou
            allows
            sending
            pendant
            dictation
            help
        }
        .motion(Motion.standard, value: needsYouRows)
        .readingWidth()
        // Its name over the page, left aligned, as every page whose first line is its name.
        .sheetScroll {
            Text("Settings").font(.profileName).foregroundStyle(Palette.fg)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .tint(Palette.fg)
        .background(Palette.sheet)
        .navigationDestination(item: $page) { ConnectionPage(connection: $0) }
        .navigationDestination(isPresented: $isDiagnosticsOpen) { DiagnosticsView() }
    }

    // MARK: Needs you

    /// What needs him, each with its one button; the group is absent when nothing does.
    private var needsYou: some View {
        RowGroup(label: "Needs you", labelColor: Palette.flag, surface: .sheet) {
            switch life.link {
            case .notPaired:
                Row(title: "Not paired", icon: "desktopcomputer", detail: "Inbox and Matters need Life on your Mac.") {
                    RowButton(title: "Pair with Life") { page = .life }
                }
            case .noAnswer:
                Row(title: "Life does not answer", icon: "desktopcomputer", detail: lifeSilence) {
                    RowButton(title: "Check") { page = .life }
                }
            case .works, .checking: EmptyView()
            }
            switch sync.link {
            case .notPaired:
                Row(title: "Server is not paired", icon: "cloud", detail: "Recording goes on; nothing is sent.") {
                    RowButton(title: "Pair") { page = .server }
                }
            case .noAnswer:
                Row(title: "Server does not answer", icon: "cloud", detail: "Audio waits on this phone.") {
                    RowButton(title: "Check") { page = .server }
                }
            case .works, .checking: EmptyView()
            }
            let transcription = TranscriptionFacts(sync)
            if let count = transcription.waiting[.creditsOut] {
                Row(
                    title: "ElevenLabs credits are out", icon: "creditcard",
                    detail: "\(conversationCount(count)) wait for words. Top up ElevenLabs and they go on their own.")
            }
            if let count = transcription.waiting[.macAway] {
                Row(
                    title: "\(conversationCount(count)) waiting for your Mac", icon: "desktopcomputer",
                    detail: transcription.macDetail)
            }
            if notificationsListed {
                let notAsked = permissions.notifications == .notAsked
                Row(
                    title: notAsked ? "Notifications not allowed yet" : "Notifications are off", icon: "bell",
                    detail: "Cards can't reach you.", state: permissions.asks[.notifications] ?? .known
                ) {
                    RowButton(
                        title: notAsked ? "Allow" : "Open", action: notAsked ? { ask(.notifications) } : openSettings)
                }
            }
        }
    }

    /// What decides the rows of "Needs you", so each one that comes or goes animates.
    private var needsYouRows: [String] {
        let waiting = TranscriptionFacts(sync).waiting
        return [
            "\(life.link)", "\(sync.link)", "\(waiting[.creditsOut] ?? 0)", "\(waiting[.macAway] ?? 0)",
            "\(notificationsListed)",
        ]
    }

    /// Notifications' problem is already in "Needs you": its row below keeps only the state.
    private var notificationsListed: Bool {
        permissions.notifications == .notAsked || permissions.notifications == .off
    }

    private var lifeSilence: String {
        let since = life.items.loadedAt.map { "Last read \($0.formatted(date: .omitted, time: .shortened)). " } ?? ""
        return since + "The Mac may be asleep."
    }

    // MARK: This phone allows

    /// The setup list's rows and words (`PhoneAccess`), as Settings rows: Allow before it was asked, Settings when
    /// limited or off. The pendant is paired from its own page.
    private var allows: some View {
        RowGroup(label: "This phone allows", surface: .sheet) {
            ForEach(PhoneAccess.allCases.filter { $0 != .health || AppleHealthReader.isAvailable }, id: \.self) {
                permission($0)
            }
        }
    }

    private func status(_ access: PhoneAccess) -> PhoneAccess.Status {
        switch access {
        case .notifications: permissions.notifications
        case .pendant:
            PhoneAccess.pendant(
                hasPendant: capture.hasKnownPendant, bluetooth: permissions.bluetooth,
                hasNone: Onboarding.read(.standard).hasNoPendant)
        case .location: permissions.location
        case .microphone: permissions.microphone
        case .health: permissions.appleHealth
        }
    }

    private func kind(_ access: PhoneAccess) -> PermissionsStore.Kind? {
        switch access {
        case .notifications: .notifications
        case .location: .location
        case .microphone: .microphone
        case .health: .appleHealth
        case .pendant: nil
        }
    }

    /// One access: its line, and its one button. Notifications' trouble is already in "Needs you", so its row has none.
    private func permission(_ access: PhoneAccess) -> some View {
        let status = status(access)
        let kind = kind(access)
        let listed = access == .notifications && notificationsListed
        return Row(
            title: access.title, icon: access.symbol, detail: access.line(status),
            state: kind.flatMap { permissions.asks[$0] } ?? .known
        ) {
            if listed {
                EmptyView()
            } else if status == .notAsked, let kind {
                RowButton(title: access.allow) { ask(kind) }
            } else if PhoneAccess.needsSettings(status) {
                RowButton(title: "Settings", action: openSettings)
            } else if status == .allowed || status == .asked {
                StateMark(glyph: .ok, word: "On")
            }
        }
        .accessibilityIdentifier("pendant.settings.\(access.rawValue)")
    }

    private func ask(_ kind: PermissionsStore.Kind) {
        Task {
            await permissions.ask(kind)
            if kind == .appleHealth { await appleHealth.sync() }
        }
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
    }

    // MARK: Sending

    private var sending: some View {
        RowGroup(label: "Sending", surface: .sheet) {
            FaceIDRow()
            AppearanceRow()
            ThreadLayoutRow()
        }
    }

    // MARK: Dictation

    /// Where his words are heard when he talks into any field: one choice, each with what it means.
    private static let dictationChoices: [(heard: ServerClient.Switches.DictationHeard, title: String, line: String)] =
        [
            (.mac, "On your Mac", "Words appear when you pause, heard on your Mac."),
            (.instant, "Instant (ElevenLabs)", "Words appear as you speak. Your audio goes to ElevenLabs."),
        ]

    private var dictation: some View {
        let heard = serverValue(.dictationHeard, feed: sync.feed.switches, pending: sync.pending)
        return RowGroup(label: "Dictation", surface: .sheet) {
            ForEach(Self.dictationChoices, id: \.heard) { choice in
                let isChosen = heard.shown == choice.heard
                Button {
                    guard !isChosen else { return }
                    Task { await sync.perform(.switches(dictationHeard: choice.heard)) }
                } label: {
                    // The chosen row carries where the change stands; the other keeps its line.
                    ServerRow(
                        title: choice.title, detail: choice.line,
                        value: isChosen || heard.shown == nil ? heard : .known(choice.heard)
                    ) { shown in
                        if isChosen, shown == choice.heard {
                            Image(systemName: "checkmark").font(.heading).foregroundStyle(Palette.fg)
                        }
                    }
                }
                .buttonStyle(.plain)
                .disabled(heard.shown == nil)
                .accessibilityAddTraits(isChosen ? .isSelected : [])
                .accessibilityIdentifier("settings.dictation.\(choice.heard.rawValue)")
            }
        }
    }

    // MARK: Pendant

    private var pendant: some View {
        RowGroup(label: "Pendant", surface: .sheet) {
            ServerRow(
                title: "Transcribe what it hears", icon: "text.alignleft",
                value: serverValue(.transcription, feed: sync.feed.switches, pending: sync.pending)
            ) {
                RowSwitch(title: "Transcribe what it hears", isOn: $0) { on in
                    Task { await sync.perform(.switches(transcription: on)) }
                }
            }
            .accessibilityIdentifier("settings.switch.transcription")
            ServerRow(
                title: "Remind me to open the app", icon: "bell.badge",
                value: serverValue(.openAppAfterMinutes, feed: sync.feed.switches, pending: sync.pending)
            ) { minutes in
                RowMenu(
                    title: "Remind me to open the app",
                    choices: choices([0, 10, 15, 30, 60], including: minutes) { $0 == 0 ? "Off" : "After \($0) min" },
                    selection: minutes
                ) { minutes in Task { await sync.perform(.switches(openAppAfterMinutes: minutes)) } }
            }
            .accessibilityIdentifier("settings.openAppAfter")
            Row(title: "Warn me at low battery", icon: "bolt.batteryblock") {
                RowMenu(
                    title: "Warn me at low battery",
                    choices: choices([0, 10, 20, 30], including: lowBattery) { $0 == 0 ? "Off" : "Below \($0)%" },
                    selection: lowBattery
                ) { percent in
                    settings.alerts.lowBattery = percent > 0
                    if percent > 0 { settings.alerts.lowBatteryPercent = percent }
                }
            }
            .accessibilityIdentifier("pendant.settings.lowBattery")
            Row(title: "Warn me when storage fills", icon: "internaldrive") {
                RowMenu(
                    title: "Warn me when storage fills",
                    choices: choices([0, 70, 80, 90], including: lowStorage) { $0 == 0 ? "Off" : "Above \($0)%" },
                    selection: lowStorage
                ) { used in
                    settings.alerts.lowPendantStorage = used > 0
                    if used > 0 { settings.alerts.lowPendantStoragePercent = 100 - used }
                }
            }
            .accessibilityIdentifier("pendant.settings.lowStorage")
        }
    }

    /// The alert's value in the menu: off, or its threshold.
    private var lowBattery: Int { settings.alerts.lowBattery ? settings.alerts.lowBatteryPercent : 0 }
    private var lowStorage: Int {
        settings.alerts.lowPendantStorage ? 100 - settings.alerts.lowPendantStoragePercent : 0
    }

    /// The menu's choices, and the stored value too when it is none of them.
    private func choices(_ options: [Int], including stored: Int, name: (Int) -> String) -> [(
        choice: Int, name: String
    )] {
        (options.contains(stored) ? options : (options + [stored]).sorted()).map { ($0, name($0)) }
    }

    private var isConnected: Bool {
        if case .ready = capture.shown.connection { true } else { false }
    }

    // MARK: Help

    private var help: some View {
        RowGroup(label: "Help", surface: .sheet) {
            Row(title: "Build", icon: "info.circle") {
                Text(Bundle.main.buildWords).font(.line).foregroundStyle(Palette.muted)
            }
            Button {
                isDiagnosticsOpen = true
            } label: {
                Row(title: "Diagnostics", icon: "waveform.path.ecg") { RowValue() }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("pendant.settings.diagnostics")
        }
    }
}

extension Bundle {
    /// "1.0 (20261120.0412) · 0e1a221": the version, the build's date and its commit (`build-stamp.txt`, the build phase in `project.yml`).
    var buildWords: String {
        let commit = url(forResource: "build-stamp", withExtension: "txt").flatMap {
            try? String(contentsOf: $0, encoding: .utf8)
        }?.trimmingCharacters(in: .whitespacesAndNewlines)
        return [appVersion, commit].compactMap { $0 }.joined(separator: " · ")
    }
}

/// A row for a value the server holds: asking, then the value; his change shows at once, then "Saved" for 2 s, or goes
/// back with the reason.
struct ServerRow<Value: Sendable & Equatable, Trailing: View>: View {
    let title: String
    var icon: String?
    var detail: String?
    let value: ServerValue<Value>
    @ViewBuilder let trailing: (Value) -> Trailing
    @State private var isSaved = false

    var body: some View {
        Row(title: title, icon: icon, detail: detail, state: value.rowState(isSaved: isSaved)) {
            if let shown = value.shown { trailing(shown) }
        }
        .savedFlash(value, $isSaved)
    }
}

extension ServerValue {
    /// As a row shows it; `isSaved`: "Saved", for 2 s after the server took his change (`savedFlash`).
    func rowState(isSaved: Bool) -> RowState {
        switch self {
        case .asking: .asking
        case .saving: .saving
        case .refused(_, let message): .refused(message)
        case .known: isSaved ? .saved : .known
        }
    }
}

extension View {
    /// `isSaved` for 2 s once `value` goes from saving to known: the server took his change.
    func savedFlash<T>(_ value: ServerValue<T>, _ isSaved: Binding<Bool>) -> some View {
        onChange(of: value) { old, new in
            if case .saving = old, case .known = new {
                isSaved.wrappedValue = true
            } else {
                isSaved.wrappedValue = false
            }
        }
        .task(id: isSaved.wrappedValue) {
            guard isSaved.wrappedValue else { return }
            try? await Task.sleep(for: .seconds(2))
            isSaved.wrappedValue = false
        }
    }
}

extension SyncStore {
    /// The owner's switches as every screen shows them: the feed's, with a change waiting in the outbox applied. A
    /// change the server refused rolls back with it.
    var switches: ServerClient.Switches? { pending.switches(over: feed.switches) }
}

/// Settings as a page: the permissions it reads, refreshed when it opens and when the app comes back from iOS Settings.
struct SettingsPage: View {
    @State private var permissions = PermissionsStore()
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        SettingsView(permissions: permissions).task(id: scenePhase) {
            if scenePhase == .active { await permissions.refresh() }
        }
    }
}
