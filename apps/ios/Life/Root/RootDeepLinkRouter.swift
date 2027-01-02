import FieldDictation
import Glance
import LifeMessaging
import LifeReadState
import LifeNavigation
import LifeSettingsMeta
import LifeThreadState
import LifeTransport
import LifeWire
import LifeUI
import Library
import OwnerSettings
import ServerAPI
import Sharing
import SwiftUI
import UIKit

@MainActor @Observable final class RootViewState {
    /// What is open over the thread: only `OutsideThread`'s cases.
    let door = OutsideThreadDoor()
    let links = RootLinks()
    /// Life's thread's dictation and its pages' (never shared with chats).
    let dictations = LifeDictations()
    /// The address tapped in a chat, while he picks its maps app.
    var addressToOpen: String?
    /// A password field on a page has focus (`SecretFieldFocused`): no Ask Life field.
    var isTypingSecret = false
    var text = ""
    /// Photos and files picked for his next ask (sent with it once Life takes files).
    var attachments: [AskAttachment] = []
    /// "Talk to Life" opened the app: the main field starts listening once, and takes it back.
    var startsTalking = false
    /// The software keyboard is up (the field's, the search's or a composer's): the compact tabs give it the room.
    var isKeyboardUp = false
    /// Whether the setup interview is asking for his words in the thread.
    var isInterviewShown = false
    /// Bounded post-answer refresh task waiting for T3's ephemeral prompt suggestion (2 s and 6 s).
    var suggestionFollowUpTask: Task<Void, Never>?
    /// Empty unverified spoken refusals already seen (seeded on first load so historical refusals never resurface).
    var seenUnverifiedRefusalIDs: Set<UUID>?
    /// Timestamp watermark of the initial thread load so loading earlier history never resurfaces old refusals.
    var voiceRefusalBaselineAt: Date?
    /// Latest newly-arrived unverified spoken refusal surfaced in the composer instead of a ghost thread row.
    var voiceRefusalNoticeID: UUID?
    /// Whether the main session pill is expanded in place.
    var isSessionPillExpanded = false
    /// Active setup-line notice, observed without mounting a zero-height top `safeAreaBar`.
    var setupLine: SetupLine?
}

extension RootView {
    static func surface(of page: OutsideThread) -> String {
        switch page {
        case .settings, .settingsPage, .settingInfo, .settingDetail, .settingsWaiting, .setupStep, .reachComputer,
            .aiSheet, .ownWords, .savedWords, .privacySheet, .phoneSheet, .settingsAsk, .computerSleepNow,
            .computerUnlock, .finishAtComputer, .gallery, .voiceLanguages:
            "settings"
        case .computerBackup: "backup"
        case .computerEncryption: "encryption"
        case .computerScreen: "computer_screen"
        case .browserTurn: "browser_turn"
        case .checkoutPage: "checkout"
        case .pendant, .pendantSheet, .pendantLightGuide: "pendant_sync"
        case .pendantPair, .pendantReplace: "pendant_pair"
        case .ownerVoiceClips: "voice_setup"
        case .pairOtherOptions: "pairing"
        case .ask: "card_action"
        case .matter, .matterHistory: "matter"
        case .profile: "person"
        case .artifact: "artifact_preview"
        case .chatPage, .chatInfo, .messageVersions, .forward, .sendRecovery: "chat_send"
        case .archivedChats: "chat_list"
        default: "other"
        }
    }

    var mapsApps: [MapsApp] {
        MapsApp.offered { app in
            app.probe.map { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) } ?? false
        }
    }

    /// Past the motion of what comes over a request.
    static let lookedAway = Duration.milliseconds(600)
    /// A draft his own message replaced keeps its place while he looks, then settles out of sight.
    func noteLooking(state: RootViewState) async {
        let isLooking = state.door.isRequestInFront && scenePhase != .background
        if !isLooking, scenePhase != .background {
            do { try await Task.sleep(for: Self.lookedAway) } catch { return }
        }
        cards.isLookedAt = isLooking
    }

    /// An address tapped in a chat: at once in the one maps app here, else he picks.
    func openInMaps(_ address: String, state: RootViewState) {
        let apps = mapsApps
        if apps.count == 1, let only = apps.first { openInMaps(only, address) } else { state.addressToOpen = address }
    }

    func openInMaps(_ app: MapsApp, _ address: String) {
        guard let url = app.url(for: .init(address: "", name: address)) else { return }
        UIApplication.shared.open(url)
    }

    /// Routes system `TabView` taps (e.g. Duo vertical rail) through the same tab-switch and root-pop behavior as
    /// `CompactTabs`, doing nothing when already at a tab's root.

    func draftFileOpening(state: RootViewState) -> DraftFileOpening {
        DraftFileOpening(
            open: { card, index, name, zoomFrom in
                state.door.open(
                    .file(FilePresentation(name: name, source: .card(card, index: index))),
                    zoom: .of(zoomFrom))
            },
            namespace: pageZoom,
            openChat: { token, name, zoomFrom in
                state.door.open(.file(FilePresentation(name: name, source: .chat(token))), zoom: .of(zoomFrom))
            },
            openPhotos: { card, items, initialIndex, zoomFrom in
                let fileItems = items.map { item in
                    FileItem(
                        name: item.name,
                        source: .card(card, index: item.index),
                        preview: Thumbnails.image("\(card)/\(item.index)")
                    )
                }
                state.door.open(
                    .file(FilePresentation(items: fileItems, initialIndex: initialIndex)),
                    zoom: .of(zoomFrom))
            }
        )
    }

    /// On Life's stack, so the thread and every page pushed on it take them.
    func lifeEnvironment(_ stack: some View, state: RootViewState) -> some View {
        stack
            .modifier(
                ProvideFillAsk(
                    actions: FillAsk(
                        fill: { fillAsk($0, state: state) },
                        reply: { await replyToAnswer($0, with: $1, state: state) },
                        answer: { answerInOwnWords($0, $1, state: state) }))
            )
            .environment(\.messageTranslationOwner, messaging.list.read.value?.owner)
            .selectionMenu { words in
                [
                    UIAction(title: "Ask Life about this") { _ in
                        fillAsk("> " + words.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n", state: state)
                    }
                ]
            }
    }

    func visibleSetupLine(state: RootViewState) -> SetupLine? {
        state.door.isRootVisible(.life) ? state.setupLine : nil
    }

    func screenInFront(state: RootViewState) -> MainSessionScreen { state.door.screenInFront(cards: cards) }

    func activeOverlayContext(state: RootViewState) -> OverlayContext? {
        guard let top = state.door.topField else { return nil }
        let isAccessibility = dynamicTypeSize.isAccessibilitySize
        let shortAsk = PhoneCopy.askLifeShort
        switch top {
        case .ask(let presentation):
            if case .voices = presentation.kind, cards.openedAsk(for: presentation.id) == nil {
                return OverlayContext(
                    ref: "voices", title: PhoneCopy.voices, matter: nil,
                    prompt: isAccessibility ? "Ask about voices" : "Ask Life about voices")
            }
            if cards.isOpenedAskSettled(id: presentation.id) { return nil }
            guard let ref = cards.openedAsk(for: presentation.id) else { return nil }
            let ask = cards.askOnAMatter(ref)
            let ownerRequest = ask?.requestForOwner
            let title =
                ownerRequest.map { AskLook(requestForOwner: $0).title(fallback: ask?.title ?? "") } ?? ask?.title
                ?? "this ask"
            let prompt: String =
                if case .evidence = presentation.kind, ownerRequest == nil {
                    isAccessibility ? shortAsk : "Ask about this message…"
                } else if ownerRequest?.draft != nil {
                    isAccessibility ? "Change this draft…" : "Ask Life to change this draft…"
                } else if ownerRequest?.group == .voice {
                    "Say who it is"
                } else if let ownerRequest, ownerRequest.isAboutWho {
                    (ownerRequest.networkIdentity?.shownName ?? ownerRequest.askedName ?? ownerRequest.contactsCard?
                        .name
                        ?? ownerRequest.suggestedParty?.name)
                        .map { "Say who \($0) is" } ?? "Say who this is"
                } else {
                    isAccessibility ? shortAsk : "Ask Life about this…"
                }
            return OverlayContext(
                kind: (ownerRequest ?? ask?.asked)?.draft.map { $0.isMail ? .mail : .message } ?? .request,
                line: ask?.replyLine,
                ref: ref,
                title: title,
                matter: ownerRequest?.conversationMatter,
                prompt: prompt
            )
        case .matter(let presentation):
            guard matters[presentation.matterId].value != nil else { return nil }
            let title = presentation.title ?? matters[presentation.matterId].value?.row.name ?? "this matter"
            let prompt: String =
                if !isAccessibility, title.count <= Self.shortMatterPromptLimit {
                    "Ask about \(title)"
                } else {
                    isAccessibility ? shortAsk : "Ask or tell Life about this"
                }
            return OverlayContext(
                kind: .matter,
                ref: presentation.matterId,
                title: title,
                matter: presentation.matterId,
                prompt: prompt
            )
        case .profile(let presentation):
            guard person[presentation.ref].value != nil else { return nil }
            let title = presentation.name ?? parties.byRef[presentation.ref]?.name ?? "this person"
            return OverlayContext(
                kind: .person,
                ref: presentation.ref,
                title: title,
                matter: nil,
                prompt: "Ask Life about \(title)…"
            )
        default:
            return nil
        }
    }

    func fieldOwner(state: RootViewState) -> ComposerOwner {
        ComposerOwner.current(door: state.door, cards: cards, matters: matters, people: person)
    }
    func isResolvingOverlay(state: RootViewState) -> Bool { !fieldOwner(state: state).canSend }
    func isLifeComposerVisible(state: RootViewState) -> Bool {
        !showsDedicatedOnboarding && !state.isTypingSecret && state.door.hasLifeComposer
    }

    /// The Life tab's bottom bar, on the thread or under `page`: the field, the compact tabs under it. Behind both,
    /// content softens in the scroll's own edge, as on a chat page (owner, 17 and 23 Dec 2026). The floating scroll-to-bottom button lives in
    /// `lifeStack`'s `ZStack(alignment: .bottom)` so it stays inside hit-testable bounds without ever changing
    /// `safeAreaBar`'s measured height (`docs/design/thread-scroll-acceptance.md` #4).
    /// Under a chat draft's own page, the chat's composer: his words there go to the person, as in the chat.

    func proveWebAddress() {
        Task { await life.proveWebAddress() }
    }

    /// Sends pending draft hand-backs, queued card answers, and offline typed asks once Life is reachable again.
    func flushOnReconnect(state: RootViewState) async {
        Task { [life] in await life.sendLiveActivityTokens() }
        await life.flushQueued()
        await thread.sendWaiting(screen: screenInFront(state: state))
    }

    /// Opens any `life:` ref in its full-screen view (Matter, Person profile, or Ask). External deep links pass

    func openScreen(_ screen: ScreenLink, isInApp: Bool = false, state: RootViewState) {
        dismissKeyboard()
        // Tapped in the app, it opens over where he is, and Back returns there.
        func show(_ page: OutsideThread) {
            if isInApp { state.door.open(page, zoom: .system) } else { state.door.replace(with: page) }
        }
        switch screen {
        case .thread:
            toThread(animated: false)
            thread.scroll.go(.bottom)
        case .share: showShare(state: state)
        case .talk:
            // Onboarding has no field; a draft being edited or a name being typed keeps its own.
            guard !showsDedicatedOnboarding, cards.draftEdit() == nil, cards.naming == nil else { return }
            toThread(animated: false)
            thread.scroll.go(.bottom)
            state.startsTalking = isInApp
        case .pendant:
            show(.pendant)
        case .pendantPair:
            guard !showsDedicatedOnboarding else { return }
            show(.pendant)
            // Pairing starts as it opens: a link from another app or a web page stops one tap before.
            if isInApp { state.door.open(.pendantPair, zoom: .system) }
        case .pendantLight:
            guard !showsDedicatedOnboarding else { return }
            show(.pendant)
            state.door.open(.pendantLightGuide, zoom: .system)
        case .voices:
            show(.ask(.voices()))
        case .agentWork:
            guard !showsDedicatedOnboarding else { return }
            toThread(animated: false)
            // Out of reach, the desktop hides the pill behind its own notice: it never opens later by itself.
            state.isSessionPillExpanded = isSessionPillVisible
        case .computerScreen:
            guard !showsDedicatedOnboarding else { return }
            // His hands are on the computer as it opens: a link from outside stops at the page with its button.
            show(isInApp ? .computerScreen() : .settings(.setting(SettingsArea.computer.rawValue)))
        case .messaging:
            // Onboarding draws no tab bar and keeps Life the tab (spec §10.1): the link opens nothing under it.
            guard !showsDedicatedOnboarding else { return }
            state.door.closeAll(in: .messaging, animated: false)
        case .settings(nil):
            show(.settings(nil))
        case .settings(let key?):
            state.door.replace(with: .settings(SettingsPlace(key)))
        case .entry(let id):
            // A "Hey Life" ask's answer or end, as a tapped thread notification opens it.
            toThread(animated: false)
            thread.focusExchange(entryId: id, calendar: Calendar.current)
            readForTap(entryId: id)
        }
    }

    /// Something shared from another app waits: the main chat comes forward, where its field takes it
    /// (`AskField.takeShares`). A draft being edited or a name being typed keeps its page, on whichever tab and under
    /// whatever page it is, and the share waits for it.

    func reconnected(state: RootViewState) { Task { await flushOnReconnect(state: state) } }

    func refreshItems() { Task { await life.refreshItems() } }

    /// Opens the pairing scanner directly (zero Settings hunt, zero unpairing) when moving to a new computer.
    func openHostMoveScanner(autoScan: Bool, state: RootViewState) {
        dismissKeyboard()
        life.autoStartPairingScanner = autoScan
        state.door.open(.settings(.phone(.pair)), zoom: .system)
    }

}
