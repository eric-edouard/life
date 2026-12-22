import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Pushes a Settings page from a row that brings its own label.
struct SettingsLink<Label: View>: View {
    let value: SettingsPath
    @ViewBuilder let label: () -> Label
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        Button {
            door.openSettings(value)
        } label: {
            label()
        }
    }
}

/// Settings: its first screen pushed on a tab's stack, or a sheet with its own stack when a link or a card opens one
/// place in it (`life://open?screen=settings/<place>`: a page of the phone, an area, a section or a setting's key).
struct SettingsScreen: View {
    var initial: SettingsPlace?
    var isPushed = false
    @Environment(\.dismiss) private var dismiss
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door
    /// Where it opened has been taken: once, after the first read on a cold cache (#2827).
    @State private var hasOpenedInitial = false

    var body: some View {
        if isPushed {
            SettingsHome()
        } else if initial == .ownerVoice && onboarding.record.showsFlow {
            OwnerVoicePage()
                .toolbar { CloseItem { dismiss() } }
                .sheetStack()
        } else if case .reconnectNetwork(let source) = initial {
            // A card or chat opens sign-in directly. Done returns to where the owner tapped.
            NetworkReconnectPage(source: source, label: NetworkName.name(source))
                .toolbar { CloseItem { dismiss() } }
                .sheetStack()
        } else {
            PageRouter(path: Binding(get: { door.settingsPath }, set: { door.settingsPath = $0 })) {
                SettingsHome()
                    .toolbar { CloseItem { dismiss() } }
                    .navigationDestination(for: SettingsPath.self) { page in
                        SettingsPageView(page: page).toolbar { CloseItem { dismiss() } }
                    }
            }
            .background(Palette.sheet)
            .presentationBackground(Palette.sheet)
            .onAppear { openInitial() }
            .task {
                await life.refreshSettings()
                openInitial()
            }
        }
    }

    /// Opens where the link said, once: at once from a kept read, else when the first read lands.
    private func openInitial() {
        guard !hasOpenedInitial, door.settingsPath.isEmpty, let initial else { return }
        switch initial {
        case .ownerVoice: door.settingsPath = [.ownerVoice]
        case .phone(let page): door.settingsPath = [.phone(page)]
        case .reconnectNetwork: return
        case .setting(let key):
            guard let view = life.settings.value else { return }
            guard let place = SettingsMap.place(of: key, in: view) else { break }
            door.settingsPath = place.path
            if let setting = place.setting.flatMap(view.setting) { door.openSetting(setting) }
        }
        hasOpenedInitial = true
    }
}

/// One page of Settings, however it was opened.
struct SettingsPageView: View {
    let page: SettingsPath
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        content.background(Palette.bg.ignoresSafeArea())
    }

    @ViewBuilder private var content: some View {
        switch page {
        case .area(.interruptions): InterruptionsPage()
        case .area(.automation): AutomationPage()
        case .area(.privacy): PrivacyPage()
        case .area(.computer): ComputerPage()
        case .area(.pendant): PendantPage()
        case .area(.phone): PhoneAreaPage()
        case .area(.aiUsage): AIUsagePage()
        case .ai(.memory): MemoryAIPage()
        case .ai(.agents): AgentAIPage()
        case .ai(.spendingLimit): SpendingLimitPage()
        case .ai(.limits): AILimitsPage()
        case .ai(.models): AIModelsPage()
        case .area(let area): UndrawnAreaPage(area: area)
        case .more(.pendant): PendantMorePage()
        case .more(.phone): PhoneMorePage()
        case .more(let area): SettingsMorePage(area: area)
        case .defaults(let area): SettingsDefaultsPage(area: area)
        case .all: AllSettingsPage()
        case .developer: DeveloperPage()
        case .section(let id): SettingsSectionPage(id: id, path: door.settingsPushes)
        case .value(SettingsMap.notificationWording): NotificationWordingPage()
        case .value(let key): SettingValuePage(key: key)
        case .phone(.connection): ComputerConnectionPage()
        case .phone(.diagnostics): DiagnosticsPage()
        case .phone(let phonePage): phonePage.view { door.openSettings(.phone($0)) }
        case .history: InstructionsHistoryPage()
        case .vault: SavedLoginsPage()
        case .updates: UpdatesPage()
        case .ownerVoice: OwnerVoicePage()
        case .ownerVoiceRecording: OwnerVoicePage(recordsAtOnce: true)
        case .voiceRecognition: VoiceRecognitionPage()
        case .speechToText: SpeechToTextPage()
        case .textAndSpacing: TextSizePage()
        case .profile(let part): ProfilePage(part: part)
        case .privacy(let part): PrivacyPartView(part: part)
        case .agent(let id): AgentPage(id: id)
        case .reconnectNetwork(let source, let label): NetworkReconnectPage(source: source, label: label)
        case .chatFilter(let id): ChatFilterPage(id: id)
        case .computerSleep: ComputerSleepPage()
        case .computerSetup: ComputerSetupPage()
        case .messagingNetworks: MessagingNetworksPage()
        case .messagingNetwork(let source): MessagingNetworkPage(source: source)
        case .chatFilters: ChatFiltersPage()
        case .agents: AgentsPage()
        #if DEBUG
            case .captureDump: CaptureDump()
        #endif
        }
    }
}

/// Pendant-only controls follow the same visibility in search and sections.
func isVisibleSetting(_ setting: Setting, view: SettingsView?) -> Bool {
    setting.isVisible(hasPendant: view?.phone.hasNoPendant != true)
}
