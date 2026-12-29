import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Group notification default (`messaging.groupNotifications`).
enum GroupNotificationsLevel: String, CaseIterable, Hashable {
    case all
    case quiet
    case off

    var title: String {
        switch self {
        case .all: "All"
        case .quiet: GlanceCopy.quiet
        case .off: GlanceCopy.off
        }
    }

    var note: String {
        switch self {
        case .all: "Every message in a group notifies you."
        case .quiet: "Group messages arrive with no sound."
        case .off: "Groups don’t notify you, unless you turn one on."
        }
    }

    var chatNotify: ChatNotify {
        switch self {
        case .all: .on
        case .quiet: .quiet
        case .off: .off
        }
    }
}

/// Shared reader for `messaging.messageNotifications` and `messaging.groupNotifications`.
enum MessageNotificationsState {
    static func map(in view: SettingsView?) -> [String: Bool]? {
        guard let setting = view?.setting(SettingsMap.messageNotifications), !setting.isUnavailable else {
            return nil
        }
        switch setting.value {
        case .record(let parts): return parts.mapValues(\.isOn)
        case .null: return [:]
        default: return [:]
        }
    }

    static func isOn(for source: String, in view: SettingsView?) -> Bool {
        map(in: view)?[source] == true
    }

    static func groupLevel(in view: SettingsView?) -> GroupNotificationsLevel {
        guard let raw = view?.setting(SettingsMap.groupNotifications)?.value.text,
            let parsed = GroupNotificationsLevel(rawValue: raw)
        else { return .all }
        return parsed
    }

    static func summary(networks: [MessagingNetwork], in view: SettingsView?) -> String {
        guard let map = map(in: view) else { return "Unknown" }
        let connected = MessagingNetwork.sorted(networks)
        guard !connected.isEmpty else { return GlanceCopy.off }
        let onCount = connected.count { map[$0.source] == true }
        if onCount == 0 { return GlanceCopy.off }
        if onCount == connected.count { return "On for all apps" }
        return "On for \(onCount) of \(connected.count) apps"
    }
}

/// Which messaging apps Life notifies him about directly, plus group chat notification default (UI spec §1.1).
struct MessageNotificationsPage: View {
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(MessagingStore.self) private var messaging
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase

    @State private var pendingMap: [String: Bool]?
    @State private var pendingGroup: GroupNotificationsLevel?
    @State private var mapFailure: String?
    @State private var groupFailure: String?
    @State private var mapPicks = 0
    @State private var groupPicks = 0

    var body: some View {
        let view = settingsRead.value
        let networks = MessagingNetwork.sorted(
            MessagingNetwork.all(
                reaches: messaging.list.read.value?.networkReach ?? [],
                integrations: integrations.value))
        let isLoaded = messaging.list.read.value != nil && integrations.value != nil
        let effectiveMap = pendingMap ?? MessageNotificationsState.map(in: view) ?? [:]
        let groupLevel = pendingGroup ?? MessageNotificationsState.groupLevel(in: view)
        let anyOn = networks.contains { effectiveMap[$0.source] == true }
        let isOutOfReach = reachability.isOutOfReach

        SettingsPageScaffold(
            title: "Message notifications",
            question: "Which apps can Life notify you about?",
            ask: .interruptions
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let onboarding { NotificationsOffRow(permissions: onboarding.permissions) }
                MessagingOutOfReach()

                if !isLoaded && networks.isEmpty {
                    if messaging.list.read.value == nil {
                        ReadWait(state: messaging.list.read)
                    } else {
                        ReadWait(state: integrations[""])
                    }
                } else if networks.isEmpty {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                        Text("Connect a messaging app first.")
                            .font(.titleLight)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                        Button("Messaging networks") {
                            door.openSettings(.messagingNetworks, zoom: .system)
                        }
                        .buttonStyle(.pill(.quiet))
                    }
                } else {
                    networkSwitches(networks: networks, map: effectiveMap)
                        .disabled(isOutOfReach)
                    SettingsFailure(text: mapFailure)

                    if anyOn {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            SettingsGroupTitle(title: "Group chats")
                            ChoiceSelector(
                                label: "Group chats",
                                choices: GroupNotificationsLevel.allCases.map { ($0, $0.title) },
                                selection: groupLevel,
                                choose: chooseGroup
                            )
                            .disabled(isOutOfReach)
                            Text(groupLevel.note)
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            SettingsFailure(text: groupFailure)
                            SettingsAside(text: "Getting a message twice? Turn off notifications in the other app.")
                            if PhoneServices.usesLocalChatNotifications {
                                SettingsAside(text: "On this Mac, Life notifies you while it’s open.")
                            }
                        }
                        .transition(Motion.appears)
                    }
                }
            }
            .motion(Motion.standard, value: anyOn)
        }
        .onChange(of: MessageNotificationsState.map(in: view)) { _, now in
            if now == pendingMap { pendingMap = nil }
        }
        .onChange(of: MessageNotificationsState.groupLevel(in: view)) { _, now in
            if now == pendingGroup { pendingGroup = nil }
        }
        .task { await settingsActions.refreshNetworks() }
        .task(id: scenePhase) { if scenePhase == .active { await onboarding?.permissions.refresh() } }
    }

    @ViewBuilder
    private func networkSwitches(networks: [MessagingNetwork], map: [String: Bool]) -> some View {
        let onCount = networks.count { map[$0.source] == true }
        let allOn = onCount == networks.count
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if networks.count > 1 {
                let partialDetail: String? =
                    onCount > 0 && onCount < networks.count ? "On for \(onCount) of \(networks.count) apps" : nil
                SettingsSwitchLine(title: "All apps", detail: partialDetail, isOn: allOn) { turnOn in
                    var next = map
                    for network in networks { next[network.source] = turnOn }
                    saveMap(next)
                }
            }
            ForEach(networks) { network in
                let isOn = map[network.source] == true
                let isSignedOut = network.isFlagged
                HStack(spacing: Metrics.Spacing.m) {
                    ProductTile(
                        product: KnownProduct(id: network.source),
                        name: network.label,
                        size: Metrics.Settings.networkTile,
                        appearance: network.integration?.appearance)
                    SettingsRowWords(
                        title: network.label,
                        detail: isSignedOut ? network.connection : nil,
                        isFlagged: isSignedOut
                    )
                    .frame(maxWidth: .infinity, alignment: .leading)
                    RowSwitch(title: network.label, isOn: isOn) { turnOn in
                        var next = map
                        next[network.source] = turnOn
                        saveMap(next)
                    }
                }
                .frame(minHeight: Metrics.Settings.networkRow)
            }
        }
    }

    private func saveMap(_ next: [String: Bool]) {
        guard let setting = settingsRead.value?.setting(SettingsMap.messageNotifications) else { return }
        pendingMap = next
        mapFailure = nil
        mapPicks += 1
        let mine = mapPicks
        let value = SettingValue.record(next.mapValues { .bool($0) })
        Task {
            let save = await settingsActions.changeSetting(setting, to: value, confirmed: false)
            guard mine == mapPicks else { return }
            pendingMap = nil
            mapFailure = save.refusal
        }
    }

    private func chooseGroup(_ level: GroupNotificationsLevel) {
        guard let setting = settingsRead.value?.setting(SettingsMap.groupNotifications),
            level != (pendingGroup ?? MessageNotificationsState.groupLevel(in: settingsRead.value))
        else { return }
        pendingGroup = level
        groupFailure = nil
        groupPicks += 1
        let mine = groupPicks
        Task {
            let save = await settingsActions.changeSetting(setting, to: .string(level.rawValue), confirmed: false)
            guard mine == groupPicks else { return }
            pendingGroup = nil
            groupFailure = save.refusal
        }
    }
}
