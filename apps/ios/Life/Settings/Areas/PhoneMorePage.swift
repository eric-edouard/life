import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The phone's settings one level down.
struct PhoneMorePage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(ReadStore<IntegrationList>.self) private var integrationsRead
    @Environment(MessagingStore.self) private var messaging
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var capture
    @Environment(\.scenePhase) private var scene
    /// Permissions are read here before they are counted, so a stale count never shows.
    @State private var hasReadPermissions = false

    var body: some View {
        PhoneMoreContent(
            permissions: permissions, networks: networks, filters: filters,
            diagnostics: DiagnosticsView.summary(life: life, sync: sync, capture: capture)
        )
        .task {
            async let settings: Void = life.refreshSettings()
            async let design: Void = life.refreshDesignCatalog()
            async let chats: Void = messaging.list.refresh()
            async let integrations: Void = life.refreshIntegrations()
            if instructions.value == nil { await life.refreshInstructions() }
            _ = await (settings, design, chats, integrations)
        }
        .task(id: scene) {
            guard scene == .active else { return }
            await onboarding.permissions.refresh()
            hasReadPermissions = true
        }
    }

    private var permissions: String? {
        guard hasReadPermissions else { return nil }
        let each = OnboardingStore.activeAccesses.map(onboarding.status).filter { $0 != .skipped }
        return "\(each.count { $0 == .allowed || $0 == .asked }) of \(each.count) allowed"
    }

    /// The first network that needs him, else how many are signed in; nil until the chat list is read.
    private var networks: String? {
        guard let reach = messaging.list.read.value?.networkReach else { return nil }
        let integrations = integrationsRead.value
        for network in reach {
            let integration = integrations?.integration("network:\(network.source)")
            if network.isFlaggedInSettings(in: integration) {
                return "\(network.label): \(network.availability(in: integration))"
            }
        }
        if let left = integrations?.phoneSignIns.first(where: { $0.needsSignIn == true }) {
            return "\(left.name) signed out"
        }
        return reach.isEmpty ? "None yet" : reach.count == 1 ? "1 network" : "\(reach.count) networks"
    }

    private var filters: String? {
        let list = messaging.list
        guard let filters = list.read.value?.filters else { return nil }
        let on = filters.count { list.isOn($0) }
        return on == 0 ? "Off" : on == 1 ? "1 filter on" : "\(on) filters on"
    }
}

private struct PhoneMoreContent: View {
    /// Each absent until it is read.
    var permissions: String?
    var networks: String?
    var filters: String?
    var diagnostics: String?
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.designCatalog) private var catalog
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(title: "More", question: SettingsArea.phone.title, ask: .phone) {
            let changed = DesignCatalog.basicDefinitions.count {
                catalog.value($0.name) != $0.default
            }
            SettingsRowButton(
                title: TextSizePage.title,
                detail: changed == 0 ? "Standard" : changed == 1 ? "1 change" : "\(changed) changes"
            ) { door.openSettings(.textAndSpacing) }
            AreaSettingLine(key: SettingsMap.siri)
            SettingsRowButton(title: "Permissions", detail: permissions) {
                door.openSettings(.phone(.permissions))
            }
            AreaSettingLine(key: SettingsMap.promptSuggestions)
            SettingsRowButton(title: "Diagnostics", detail: diagnostics) { door.openSettings(.phone(.diagnostics)) }
            SettingsGroupTitle(title: "Messaging")
            SettingsRowButton(
                title: "Messaging networks", detail: networks, id: AID.settingsSection("messaging")
            ) { door.openSettings(.messagingNetworks) }
            SettingsRowButton(title: "Chat filters", detail: filters) {
                door.openSettings(.chatFilters)
            }
            AreaSettingLine(key: SettingsMap.chatGrouping)
            AreaMoreFoot(
                area: .phone, drawn: [SettingsMap.siri, SettingsMap.promptSuggestions, SettingsMap.chatGrouping])
            if settings.value == nil { ReadWait(state: settings[""]) }
        }
    }
}

#if DEBUG
    #Preview("More, phone") {
        PhoneMoreContent(permissions: "4 of 5 allowed", networks: "Telegram: Signed out", filters: "1 filter on")
            .areaPreview()
    }
    #Preview("More, phone, dark, long") {
        PhoneMoreContent(
            permissions: "5 of 5 allowed", networks: "Facebook Messenger: Status unavailable", filters: "12 filters on"
        ).areaPreview(["phone.siri": "false"]).preferredColorScheme(.dark)
    }
    #Preview("More, phone, unknown") {
        PhoneMoreContent().areaPreview(unknown: ["phone.siri", "phone.messagingRows"])
    }
    #Preview("More, phone, nothing read") { PhoneMoreContent().areaPreview(isRead: false) }
#endif
