import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One page of Settings, however it was opened.
struct SettingsPageView: View {
    let page: SettingsPath
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(ReadStore<RegisteredAgents>.self) private var agents

    var body: some View {
        destinationContent { content }.background(Palette.bg.ignoresSafeArea()).environment(\.settingsAsk, page.ask)
            .task { await readForLink() }
    }

    /// A link opens a page with none of the pages above it, whose reads it would have shown: what is missing is read, and
    /// what this page is about is read again, since Life may just have changed it.
    private func readForLink() async {
        let isAboutAgents =
            switch page {
            case .agent, .privacy(.sharedWith): true
            default: false
            }
        let isAboutInstructions: Bool =
            switch page {
            case .history, .preferences, .preference, .learnedSkill: true
            default: false
            }
        let (needsSettings, needsInstructions, needsAgents) = (
            settings.value == nil, instructions.value == nil || isAboutInstructions,
            agents.value == nil || isAboutAgents
        )
        async let first: Void = needsSettings ? life.refreshSettings() : ()
        async let second: Void = needsInstructions ? life.refreshInstructions() : ()
        async let third: Void = needsAgents ? life.refreshRegisteredAgents() : ()
        _ = await (first, second, third)
    }

    @ViewBuilder private var content: some View {
        switch page {
        case .area(.interruptions): InterruptionsPage()
        case .area(.automation): AutomationPage()
        case .area(.privacy): PrivacyPage()
        case .area(.security): SecurityPage()
        case .area(.computer): ComputerPage()
        case .area(.pendant): PendantView()
        case .area(.phone): PhoneAreaPage()
        case .area(.aiUsage): AIUsagePage()
        case .ai(.memory): MemoryAIPage()
        case .ai(.agents): AgentAIPage()
        case .ai(.spendingLimit): SpendingLimitPage()
        case .ai(.limits): AILimitsPage()
        case .ai(.models): AIModelsPage()
        case .more(.pendant): PendantMorePage()
        case .more(.phone): PhoneMorePage()
        case .more(.aiUsage): AIMorePage()
        case .more(.computer): ConnectionAndSetupPage()
        case .more(let area): SettingsMorePage(area: area)
        case .defaults(let area): ChangedByYouPage(area: area)
        case .all: AllSettingsPage()
        case .developer: DeveloperPage()
        case .section(let id): SettingsSectionPage(id: id)
        case .value(SettingsMap.notificationWording): NotificationWordingPage()
        case .value(SettingsMap.nightlyReport): ComputerAlertsPage()
        case .value(TodoApp.key): TodoListPage()
        case .value(let key): SettingValuePage(key: key)
        case .phone(let phonePage): phonePage.view
        case .history: InstructionsHistoryPage()
        case .preferences: PreferencesPage()
        case .learnedSkill(let id): LearnedSkillPage(id: id)
        case .preference(let key): PreferenceDetailPage(key: key)
        case .codes: OwnerCodesPage()
        case .vault: VaultPage()
        case .vaultPart(.logins): VaultLoginsPage()
        case .vaultPart(.cards): VaultCardsPage()
        case .vaultPart(.computerPassword): VaultComputerPasswordPage()
        case .vaultPart(.sites): VaultSignedInSitesPage()
        case .vaultPart(.onePassword): VaultOnePasswordPage()
        case .vaultPart(.sync): VaultSyncPage()
        case .updates: UpdatesPage()
        case .ownerVoice: HeyLifePage()
        case .ownerVoiceRecording: HeyLifePage(begins: .voice)
        case .ownerVoicePractice: HeyLifePage(begins: .practice)
        case .voiceRecognition: VoiceRecognitionPage()
        case .lightGuide: LightGuidePage()
        case .pendantLight: PendantLightPage()
        case .pendantChange: PendantChangePage()
        case .speechToText: SpeechToTextPage()
        case .recordingPrivacy: RecordingPrivacyPage().task { await life.refreshSettings() }
        case .newVoices: NewVoicesPage()
        case .textAndSpacing: TextSizePage()
        case .profile(let part): ProfilePage(part: part)
        case .privacy(let part): PrivacyPartView(part: part)
        case .agent(let id): AgentPage(id: id)
        case .reconnectNetwork(let source, let label): NetworkSignIn(source: source, label: label)
        case .chatFilter(let id): ChatFilterPage(id: id)
        case .computerSleep: ComputerSleepPage()
        case .rememberedScreen:
            RememberedScreenPage(way: life.screenTodayWay, held: life.screenTodayStore.value)
        case .connectionAndSetup: ConnectionAndSetupPage()
        case .computerSetup: ComputerSetupPage()
        case .messagingNetworks: MessagingNetworksPage()
        case .messagingNetwork(let source): MessagingNetworkPage(source: source)
        case .messageNotifications: MessageNotificationsPage()
        case .notificationSounds: NotificationSoundsPage()
        case .notificationSound(let place): NotificationSoundPage(place: place)
        case .chatFilters: ChatFiltersPage()
        case .agents: AgentsPage()
        case .connectionDetails: ConnectionDetailsPage()
        case .goalEdit(let number): GoalEditRoute(number: number)
        case .addLanguage: AddLanguageRoute()
        case .plugins: PluginsPage()
        case .plugin(let id): PluginPage(pluginID: id)
        case .liveVoice: LiveVoicePage()
        case .liveVoiceVoices: LiveVoiceVoicesPage()
        #if DEBUG
            case .captureDump: CaptureDump()
        #endif
        }
    }
}

extension SettingsPath {
    /// What "Ask for any change" is about on this page.
    var ask: SettingsAsk {
        switch self {
        case .area(let area): area.ask
        case .defaults(let area): area?.ask ?? .home
        case .more(let area): area.ask
        case .ai: .aiUsage
        case .value(SettingsMap.notificationWording), .value(SettingsMap.nightlyReport), .messageNotifications,
            .notificationSounds, .notificationSound:
            .interruptions
        case .ownerVoice, .ownerVoiceRecording, .ownerVoicePractice, .voiceRecognition, .lightGuide, .pendantLight,
            .pendantChange, .speechToText, .recordingPrivacy, .newVoices, .liveVoice, .liveVoiceVoices:
            .pendant
        case .phone, .textAndSpacing: .phone
        case .privacy(.connectedApps), .vault, .vaultPart, .codes: .security
        case .privacy, .profile, .goalEdit, .addLanguage: .privacy
        case .computerSleep, .rememberedScreen, .computerSetup, .connectionAndSetup, .connectionDetails, .updates,
            .developer:
            .computer
        case .agents, .agent: .automation
        case .preferences, .preference, .learnedSkill: .preferences
        default: .home
        }
    }
}
