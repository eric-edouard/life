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
            case .messaging(.archivedChats): ArchivedChats()
            case .messaging(.chatPage(let presentation)): ChatPage(presentation: presentation)
            case .messaging(.chatInfo(let target)): ChatInfoSheet(target: target)
            case .messaging(.draftLanding(let presentation)): DraftLandingPage(presentation: presentation)
            case .plugin(.chat(let session)):
                if life.pairedTarget == session.target { PluginChatPage(session: session) }
            case .project(let presentation):
                ProjectPage(
                    presentation: presentation,
                    isHidden: { !life.hidden.showsHiddenInLife && life.hidden.hiddenInLife.hides(matterID: $0) },
                    refresh: { await life.refreshProject(presentation.projectID) })
            case .pendant(.home): PendantView()
            case .settings(.root(let initial)): SettingsScreen(initial: initial, isPushed: true)
            case .settings(.page(let page)): SettingsPageView(page: page)
            // Sheets, pickers and dialogs presented modally over the root (never pushed here).
            case .settings, .computer, .pendant, .mediaPicker, .vault, .messaging, .plugin,
                .confirm, .pairOtherOptions:
                EmptyView()
            }
        }
    }
}
