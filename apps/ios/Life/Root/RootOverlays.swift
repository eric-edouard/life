import FieldDictation
import Glance
import LifeMessaging
import LifeReadState
import LifeNavigation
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

extension View {
    /// Notes on the thread that he opened `screen`: a phone change, sent with his next words.
    func notesOpening(_ screen: PhoneChange.Value) -> some View { modifier(OpeningNote(screen: screen)) }
}

struct OpeningNote: ViewModifier {
    /// None in a preview.
    @Environment(LifeThread.self) var thread: LifeThread?
    let screen: PhoneChange.Value

    func body(content: Content) -> some View { content.onAppear { thread?.note(.opened, screen) } }
}

/// What Messaging's loops follow: window visibility, focus and tab.
struct MessagingFront: Equatable {
    let visibility: LiveReadVisibility
    let tab: AppTab
}

/// Reads the Pendant's status here, not in `RootView.body`: it changes about once a second, and only this redraws.
struct PairingReports: ViewModifier {
    @Environment(CaptureStore.self) var capture
    @Environment(OnboardingStore.self) var onboarding

    func body(content: Content) -> some View {
        content
            .onChange(of: capture.shown.connection) { onboarding.reporter.connection(capture.shown.connection) }
            .onChange(of: capture.shown.firmwareRevision) {
                onboarding.reporter.firmware(capture.shown.firmwareRevision)
            }
            .onChange(of: capture.lastCaughtUp) { onboarding.reporter.caughtUp() }
    }
}

/// Observe sends and replies here so each thread revision doesn't rebuild both hosted tabs.
struct ThreadObserver: ViewModifier {
    let thread: LifeThread
    let life: LifeStore
    @Binding var attachments: [AskAttachment]
    @Environment(\.scenePhase) var scenePhase
    let onAnswer: () -> Void
    let onEntriesChanged: () -> Void
    let onBubbleChanged: () -> Void

    /// The files the phone may keep a copy of: his thread's, and the tray's.
    private var keptFileIDs: Set<String> {
        thread.shownFileIDs.union(attachments.compactMap(\.sent?.id))
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: thread.latestLandedAnswer) { onAnswer() }
            .onChange(of: thread.entries.map(\.id), initial: true) { onEntriesChanged() }
            .onChange(of: thread.heyLifeBubble?.id) { onBubbleChanged() }
            .onChange(of: keptFileIDs, initial: true) { _, ids in life.dropFiles(except: ids) }
            .haptic(.impact(weight: .light), trigger: thread.asksSent) { _, _ in scenePhase == .active }
    }
}

/// What the root hands every page under it as closures, each made once. Made again by each of the root's draws, no two are
/// equal, and all of every mounted page takes them in anew at each change of tab.
@MainActor final class RootLinks {
    var draftFileOpening: DraftFileOpening?
    var handle: (URL) -> OpenURLAction.Result = { _ in .systemAction }
    private lazy var opening = OpenURLAction { [weak self] in self?.handle($0) ?? .systemAction }

    /// What a tapped link does, by the root's latest `handle`.
    func openURL(_ handle: @escaping (URL) -> OpenURLAction.Result) -> OpenURLAction {
        self.handle = handle
        return opening
    }

    func draftFiles(_ make: () -> DraftFileOpening) -> DraftFileOpening {
        let made = draftFileOpening ?? make()
        draftFileOpening = made
        return made
    }
}
