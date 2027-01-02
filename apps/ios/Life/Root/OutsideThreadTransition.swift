import LifeNavigation
import LifeUI
import SwiftUI

extension OutsideThread: TabbedPage {
    var modalNavigation: ModalNavigation? {
        switch self {
        // A network's sign-in alone has no stack to open a page of Settings in.
        case .settings(.some(.reconnectNetwork)): nil
        case .settings(.some): .settings
        case .forward: .forward
        default: nil
        }
    }
    var isReconnect: Bool { if case .reachComputer = self { true } else { false } }
    /// Messaging's own pages open on it; every other page on the tab it is opened from.
    var tab: AppTab? {
        switch self {
        case .archivedChats, .chatPage: .messaging
        case .draftLanding(let landing): landing.isOnMessaging ? .messaging : nil
        default: nil
        }
    }

    var coversRoot: Bool {
        switch self {
        case .settings(nil), .pendant, .pluginChat: true
        default: false
        }
    }

    /// Pages pushed on a tab's `NavigationStack`, beneath the persistent `AskField`.
    var isPushed: Bool {
        switch self {
        case .ask, .matter, .matterHistory, .profile, .chatInfo, .file, .artifact, .archivedChats, .chatPage,
            .pluginChat, .draftLanding, .pendant, .settings(nil), .settingsPage, .project:
            true
        case .settings(.some),
            .ownerVoiceClips, .voiceNamePicker, .settingInfo, .settingDetail, .voiceLanguages,
            .computerSleepNow, .computerBackup, .computerEncryption, .computerUnlock, .computerSpeechModels,
            .finishAtComputer, .settingsWaiting, .setupStep, .reachComputer, .aiSheet,
            .ownWords, .savedWords, .privacySheet, .phoneSheet, .pendantSheet, .settingsAsk,
            .pendantPair, .pendantReplace, .pendantLightGuide, .confirm, .filesPicker,
            .loginSources, .loginSource, .vaultSync, .loginImport, .addCard, .photos, .camera, .computerScreen,
            .browserTurn,
            .checkoutPage, .messageVersions,
            .pluginAnnotation, .leavePluginChat, .forward, .sendRecovery, .pairOtherOptions, .gallery:
            false
        }
    }

    /// Every page but a chat (its composer is its own), chat info, file, artifact, Pendant, or Settings screen, which
    /// keeps the field's words, attachments and draft edit untouched below it.

    /// An Ask page's id: `ThreadRequests` reads the top one's ask from them (`openRef(onTop:)`).
    var askID: UUID? { if case .ask(let page) = self { page.id } else { nil } }

    /// Only the tabs' roots and `ChatPage` show bottom `CompactTabs` (all share a bottom
    /// composer + `BottomTabBlurOverlay`). Every other pushed detail page hides bottom tabs cleanly (owner, 26 Dec 2026).
    var hidesTabs: Bool {
        if case .chatPage = self { return false }
        return isPushed
    }

    var isLanding: Bool { if case .draftLanding = self { true } else { false } }
}

/// What is open over each tab, kept by `TabbedPages` (Kit, where it is tested); the door adds only SwiftUI's animation.

enum ZoomOrigin: Hashable, Sendable {
    case from(String)
    case system

    var sourceID: String? {
        switch self {
        case .from(let id): id
        case .system: nil
        }
    }

    static func of(_ id: String?) -> ZoomOrigin { id.map(ZoomOrigin.from) ?? .system }
}

extension View {
    /// Attaches root-level modal presentation (Settings, Pendant, confirmations, pickers) and shares the door.
    func outsideThreadDoor(_ door: OutsideThreadDoor) -> some View {
        modifier(ModalLevel(level: 0))
            .environment(door)
    }
}

struct PageTransition: ViewModifier {
    let source: String?
    @Environment(\.pageZoom) private var zoom

    func body(content: Content) -> some View {
        if let source, let zoom {
            content.navigationTransition(.zoom(sourceID: source, in: zoom))
        } else {
            content
        }
    }
}

/// One page pushed over the thread: an Ask, Matter or Profile, on the thread's ground. It keeps what it shows while
/// the system slides it away, after the door has let it go.
