import LifeUI
import LifeWire
import SwiftUI

/// Return the group directly so the caller keeps the same SwiftUI identity and modifier chain.
@MainActor enum RoutePageContent {
    static func view(for route: OutsideThread, life: LifeStore) -> some View {
        Group {
            switch route {
            case .ask(let presentation): CardFullScreenView(presentation: presentation)
            case .matter(let presentation): MatterFullScreenView(presentation: presentation)
            case .matterHistory(let presentation): MatterHistoryView(presentation: presentation)
            case .profile(let presentation): ProfileFullScreenView(presentation: presentation)
            case .file(let presentation): FilePage(presentation: presentation)
            case .artifact(let presentation): ArtifactPreviewPage(presentation: presentation)
            case .archivedChats: ArchivedChats()
            case .chatPage(let presentation): ChatPage(presentation: presentation)
            case .chatInfo(let target): ChatInfoSheet(target: target)
            case .draftLanding(let presentation): DraftLandingPage(presentation: presentation)
            case .pluginChat(let session):
                if life.pairedTarget == session.target { PluginChatPage(session: session) }
            case .project(let presentation):
                ProjectPage(
                    presentation: presentation,
                    isHidden: { !life.showsHiddenInLife && life.hiddenInLife.hides(matterID: $0) },
                    refresh: { await life.refreshProject(presentation.projectID) })
            case .pendant: PendantView()
            case .settings(let initial): SettingsScreen(initial: initial, isPushed: true)
            case .settingsPage(let page): SettingsPageView(page: page)
            // Sheets, pickers and dialogs presented modally over the root (never pushed here).
            case .ownerVoiceClips, .voiceNamePicker, .settingInfo, .settingDetail, .voiceLanguages,
                .computerSleepNow, .computerBackup, .computerEncryption, .computerUnlock, .computerSpeechModels,
                .finishAtComputer, .settingsWaiting, .setupStep, .reachComputer, .aiSheet,
                .ownWords, .savedWords, .privacySheet, .phoneSheet, .pendantSheet, .settingsAsk,
                .pendantPair, .pendantReplace, .pendantLightGuide, .confirm, .filesPicker,
                .loginSources, .loginSource, .vaultSync, .loginImport, .addCard, .photos, .camera, .computerScreen,
                .browserTurn,
                .checkoutPage, .messageVersions,
                .pluginAnnotation, .leavePluginChat, .forward, .sendRecovery, .pairOtherOptions, .gallery:
                EmptyView()
            }
        }
    }
}
