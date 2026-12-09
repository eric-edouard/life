import Library
import LifeConnector
import LifeUI
import OwnerSettings
import ServerAPI
import SwiftUI

/// Life's settings block (`LifeBlock.settings`), and each page of the
/// Settings screen (`SettingsContent`): every setting acts in place, a switch with its tick for a second, a value
/// as pills, a choice as option cards. No keys: every setting, in groups, in the order of what breaks the app (what needs
/// him, sending, dictation, the Pendant, what this phone allows, help). Only real keys are drawn (one this phone doesn't
/// have is left out); `aura`, the halo settings, only when named. An `offer` is one more switch, off, whose tap says the
/// question's words to Life, and which shows on once said. Help's pills open their Settings pages.
struct LiveSettingsBlock: View {
    var keys: [SettingsKey]?
    var offer: LifeBlock.Offer?
    /// Says the offer's words to Life; whether they went.
    var say: (String) -> Bool = { _ in false }
    /// Opens a Settings sub-screen (push inside `SettingsScreen`, else opens the Settings sheet at that destination).
    var open: ((SettingsKey) -> Void)?
    @State private var isOffered = false
    @State private var reminderSaved = false
    @State private var permissions = PermissionsStore()

    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var capture
    @Environment(AppleHealthReader.self) private var appleHealth
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Bindable private var settings = Settings.shared

    private static let all: [SettingsKey] = [.needs, .appear, .messaging, .dictation, .pendant, .allows, .help]
    /// The switches and values that share one box ("Look": the appearance and the halo's).
    private static let boxed: [SettingsKey] = [.appear, .aura]

    private var shown: [SettingsKey] { keys ?? Self.all }

    /// One group of the block: a key's, or the box its boxed keys and the offer share.
    private enum Part: Hashable {
        case box
        case key(SettingsKey)
    }

    /// The groups in order: the box where the first boxed key (or the offer) stands.
    private var groups: [Part] {
        var groups: [Part] = []
        for group in shown.map({ Self.boxed.contains($0) ? Part.box : .key($0) }) + (offer == nil ? [] : [.box])
        where !groups.contains(group) {
            groups.append(group)
        }
        return groups
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            ForEach(groups, id: \.self) { group($0) }
        }
        .motion(Motion.standard, value: needsYouRows)
        .task(id: scenePhase) {
            guard scenePhase == .active, shown.contains(.allows) || shown.contains(.needs) else { return }
            await permissions.refresh(noting: life.thread)
        }
    }

    @ViewBuilder private func group(_ group: Part) -> some View {
        switch group {
        case .box:
            section("Look") {
                SettingsBlock {
                    ForEach(shown.filter(Self.boxed.contains), id: \.self) { key in boxRow(key) }
                    if let offer {
                        SettingSwitchRow(title: offer.label, isOn: isOffered) { _ in
                            isOffered = say(offer.label)
                        }
                    }
                }
            }
        case .key(.needs): needsYou
        case .key(.messaging): section("Messaging") { MessagingSettings() }
        case .key(.dictation): section("Dictation") { dictation }
        case .key(.pendant): if !hasOnlyPhone { section("Pendant") { pendant } }
        case .key(.allows): section("This phone allows") { rows { allows } }
        case .key(.help): section("Help") { help }
        case .key(.connection):
            let serverFirst = life.link.mark.glyph != .flag && sync.link.mark.glyph == .flag
            let connections: [Connection] = serverFirst ? [.server, .life] : [.life, .server]
            ForEach(connections, id: \.self) { connection in
                section(connection.name, isAlwaysLabelled: true) {
                    ConnectionPage(connection: connection, onPair: { openDestination(.pair) })
                }
            }
        case .key(.diagnostics): DiagnosticsView()
        case .key(.backup): BackupView()
        case .key(.pair): PairingCard()
        case .key(.appear), .key(.aura): EmptyView()  // boxed: drawn in `.box`
        }
    }

    /// A group under its name, when the block shows more than one.
    private func section(_ label: String, isAlwaysLabelled: Bool = false, @ViewBuilder content: () -> some View)
        -> some View
    {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if isAlwaysLabelled || groups.count > 1 {
                Text(label).font(.threadStrong).padding(.horizontal, Metrics.Spacing.l).accessibilityAddTraits(
                    .isHeader)
            }
            content()
        }
    }

    /// `Row`s in one box: each row pads itself.
    private func rows(@ViewBuilder _ content: () -> some View) -> some View {
        VStack(spacing: 0) { content() }.card()
    }

    @ViewBuilder private func boxRow(_ key: SettingsKey) -> some View {
        switch key {
        case .appear: AppearanceRow()
        default: AuraBlock()
        }
    }

    private func openDestination(_ destination: SettingsKey) {
        if let open {
            open(destination)
        } else {
            door?.open(.settings(destination))
        }
    }

    // MARK: Needs you

    /// What needs him, each with its one button; the group is absent when nothing does.
    private var needsYou: some View {
        RowGroup(label: "Needs you", labelColor: Palette.flag) {
            switch life.link {
            case .notPaired:
                Row(
                    title: "Not paired", icon: "desktopcomputer",
                    detail: "Inbox and Matters need Life on your computer."
                ) {
                    RowButton(title: "Pair with Life") { openDestination(.pair) }
                }
            case .noAnswer:
                Row(title: "Life does not answer", icon: "desktopcomputer", detail: lifeSilence) {
                    RowButton(title: "Check") { openDestination(.connection) }
                }
            case .works, .checking: EmptyView()
            }
            switch sync.link {
            case .notPaired where hasOnlyPhone: EmptyView()
            case .notPaired:
                Row(title: "Server is not paired", icon: "cloud", detail: "Recording goes on; nothing is sent.") {
                    RowButton(title: "Pair") { openDestination(.pair) }
                }
            case .noAnswer:
                Row(title: "Server does not answer", icon: "cloud", detail: "Audio waits on this phone.") {
                    RowButton(title: "Check") { openDestination(.connection) }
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
                    title: "\(conversationCount(count)) waiting for your computer", icon: "desktopcomputer",
                    detail: transcription.macDetail)
            }
            if notificationsListed {
                let notAsked = permissions.notifications == .notAsked
                Row(
                    title: notAsked ? "Notifications not allowed yet" : "Notifications are off", icon: "bell",
                    detail: "Life's questions can't reach you.", state: permissions.asks[.notifications] ?? .known
                ) {
                    RowButton(
                        title: notAsked ? "Allow" : "Open", action: notAsked ? { ask(.notifications) } : openSettings)
                }
            }
        }
    }

    private var hasOnlyPhone: Bool { onboarding.hasOnlyPhone(hasKnownPendant: capture.hasKnownPendant) }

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
        let since =
            life.asks.items.loadedAt.map { "Last read \($0.formatted(date: .omitted, time: .shortened)). " } ?? ""
        return since + "Your computer may be asleep."
    }

    // MARK: This phone allows

    /// The setup list's rows and words (`PhoneAccess`): Allow before it was asked, Settings when limited or off. The
    /// pendant is paired from its own page.
    private var allows: some View {
        ForEach(PhoneAccess.allCases.filter { $0 != .health || AppleHealthReader.isAvailable }, id: \.self) {
            permission($0)
        }
    }

    /// One access: its line, and its one button. Notifications' trouble is already in "Needs you", so its row has none.
    private func permission(_ access: PhoneAccess) -> some View {
        let status = permissions.status(
            access, hasPendant: capture.hasKnownPendant, hasNoPendant: onboarding.record.hasNoPendant)
        let kind = PermissionsStore.kind(access)
        let listed = access == .notifications && notificationsListed && shown.contains(.needs)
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
            if kind == .appleHealth { await appleHealth.sync(sync.client) }
        }
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
    }

    // MARK: Dictation

    /// Where his words are heard when he talks into any field: option cards, each with what it means.
    private static let dictationChoices: [(heard: ServerClient.Switches.DictationHeard, title: String, line: String)] =
        [
            (.mac, "On your computer", "Words appear when you pause, heard on your computer."),
            (.instant, "Instant (ElevenLabs)", "Words appear as you speak. Your audio goes to ElevenLabs."),
        ]

    @ViewBuilder private var dictation: some View {
        let heard = serverValue(.dictationHeard, feed: sync.feed.switches, pending: sync.pending)
        ChoiceCards(
            options: Self.dictationChoices.map { ($0.title, $0.line) },
            chosen: Self.dictationChoices.firstIndex { $0.heard == heard.shown } ?? -1
        ) { index in
            let choice = Self.dictationChoices[index].heard
            guard heard.shown != choice else { return }
            Task { await sync.perform(.switches(dictationHeard: choice)) }
            life.thread.note(.dictation, choice == .instant ? .instant : .mac)
        }
        .disabled(heard.shown == nil)
        .accessibilityIdentifier("settings.dictation")
        if case .refused(_, let message) = heard {
            Text(message).font(.line).foregroundStyle(Palette.flag).padding(.horizontal, Metrics.Spacing.l)
        }
    }

    // MARK: Pendant

    /// Its switch, and each warning as value pills.
    private var pendant: some View {
        rows {
            ServerRow(
                title: "Transcribe what it hears", icon: "text.alignleft",
                value: serverValue(.transcription, feed: sync.feed.switches, pending: sync.pending),
                outOfReach: life.isOutOfReach ? OutOfReachNotice.of(isOffline: life.isOffline).title : nil
            ) {
                RowSwitch(title: "Transcribe what it hears", isOn: $0) { on in
                    Task { await sync.perform(.switches(transcription: on)) }
                    life.thread.note(.transcription, .of(on))
                }
            }
            .accessibilityIdentifier("settings.switch.transcription")
            Group {
                let minutes = serverValue(.openAppAfterMinutes, feed: sync.feed.switches, pending: sync.pending)
                if let shown = minutes.shown {
                    values(
                        "Remind me to open the app", PhoneChange.Key.openAppReminder.numbers, shown,
                        isTicked: reminderSaved
                    ) {
                        $0 == 0 ? "Off" : "\($0) min"
                    } set: {
                        minutes in
                        Task { await sync.perform(.switches(openAppAfterMinutes: minutes)) }
                        if let value = PhoneChange.Value.minutes(minutes) { life.thread.note(.openAppReminder, value) }
                    }
                    .savedFlash(minutes, $reminderSaved)
                    .accessibilityIdentifier("settings.openAppAfter")
                }
                values(
                    "Warn me at low battery", PhoneChange.Key.pendantBatteryWarning.numbers,
                    settings.alerts.lowBatteryWarning
                ) {
                    $0 == 0 ? "Off" : "\($0)%"
                } set: {
                    percent in
                    settings.alerts.lowBatteryWarning = percent
                    if let value = PhoneChange.Value.percent(percent) {
                        life.thread.note(.pendantBatteryWarning, value)
                    }
                }
                .accessibilityIdentifier("pendant.settings.lowBattery")
                values(
                    "Warn me when storage fills", PhoneChange.Key.pendantStorageWarning.numbers,
                    settings.alerts.storageFullWarning
                ) {
                    $0 == 0 ? "Off" : "\($0)%"
                } set: {
                    used in
                    settings.alerts.storageFullWarning = used
                    if let value = PhoneChange.Value.percent(used) { life.thread.note(.pendantStorageWarning, value) }
                }
                .accessibilityIdentifier("pendant.settings.lowStorage")
            }
            .padding(.horizontal, Metrics.Spacing.l)
        }
    }

    /// A value as equal pills, the chosen one filled: the stored value too when it is none of them.
    private func values(
        _ title: String, _ options: [Int], _ stored: Int, isTicked: Bool? = nil, name: @escaping (Int) -> String,
        set: @escaping (Int) -> Void
    ) -> some View {
        let choices = options.contains(stored) ? options : (options + [stored]).sorted()
        return SettingValueRow(title: title, choices: choices.map(name), selection: name(stored), isTicked: isTicked) {
            picked in
            if let value = choices.first(where: { name($0) == picked }) { set(value) }
        }
    }

    // MARK: Help

    /// The build, and Diagnostics and Backup as pills that ask for their turns.
    private var help: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            rows {
                Row(title: "Build", icon: "info.circle") {
                    Text(Bundle.main.buildWords).font(.line).foregroundStyle(Palette.muted)
                }
            }
            #if DEBUG
                rows {
                    Row(title: "Component gallery", icon: "square.grid.2x2") {
                        RowButton(title: "Open") { door?.open(.gallery) }
                    }
                }
            #endif
            PillRow {
                Button("Connection") { openDestination(.connection) }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .accessibilityIdentifier("pendant.settings.connection")
                Button("Diagnostics") { openDestination(.diagnostics) }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .accessibilityIdentifier("pendant.settings.diagnostics")
                Button("Backup") { openDestination(.backup) }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .accessibilityIdentifier("pendant.settings.backup")
                Button("Pair") { openDestination(.pair) }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .accessibilityIdentifier("pendant.settings.pair")
            }
        }
    }
}

/// Paste: only a pairing link goes on, to `RootView`, which asks before it applies (the pairing turn); the token it
/// carries is never drawn. Anything else says so in `refusal`.
struct PairLinkPaste: View {
    @Binding var refusal: String?
    var isLarge: Bool = false
    var onAccepted: () -> Void = {}
    @Environment(\.openURL) private var openURL

    var body: some View {
        let button = PasteButton(payloadType: String.self) { pasted in
            guard let text = pasted.first?.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
            if let url = URL(string: text), PairOffer(link: url) != nil {
                refusal = nil
                onAccepted()
                openURL(url)
            } else {
                refusal = "That isn't a pairing link."
            }
        }
        .buttonBorderShape(.capsule)

        if isLarge {
            button.labelStyle(.titleAndIcon).controlSize(.large)
        } else {
            button.labelStyle(.titleOnly)
        }
    }
}
