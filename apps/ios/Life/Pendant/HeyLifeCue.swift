import AudioPipeline
import AudioToolbox
import Foundation
import Glance
import Intents
import LifeThreadState
import LifeUI
import LifeWire
import UIKit
import UserNotifications

@MainActor
enum HeyLifeLocalFeedback {
    nonisolated static let id = ThreadNotification.localWakeId
    private static var clearing: Task<Void, Never>?

    static func show(_ ask: SpokenAskState, isFirst: Bool) {
        switch ask.phase {
        case .answered, .entryEnded:
            clear()
            return
        case .listening, .transcribing, .answering, .ended: break
        }
        let shown = HeyLifePresentation(ask)
        let content = UNMutableNotificationContent()
        // Listening says what the wake's instant notification always said (the owner's words, 21 Dec 2026).
        (content.title, content.body) =
            ask.phase == .listening
            ? (HeyLifePresentation.heard, HeyLifePresentation.listening) : (shown.title, shown.subline ?? "Hey Life")
        if HeyLifeCue.shouldAttachWakeSound(for: ask, isFirst: isFirst) {
            content.sound = UNNotificationSound(named: UNNotificationSoundName(HeyLifeCue.Kind.wake.filename))
            content.interruptionLevel = .timeSensitive
        } else {
            content.interruptionLevel = .passive
        }
        content.userInfo = ThreadNotification.localWakeUserInfo
        let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in
            // A local ask that could not be shown has no one else to tell.
        }
        clearing?.cancel()
        // Runs late if the app is suspended: on its next wake, which is the soonest anything of the app's can.
        clearing = Task {
            try? await Task.sleep(for: .seconds(HeyLifeActivityStep.endStays))
            if !Task.isCancelled { clear() }
        }
    }

    static func clear() {
        clearing?.cancel()
        clearing = nil
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
    }
}

/// Distinct, quiet eyes-free audio cues for Hey Life transitions (wake heard, sent/on-it, answered, definitive failure).
/// Delegates routing/deduplication to `HeyLifeCueRouter` so local notifications and state transitions never double-play,
/// preserves quiet/Focus/notification-sound settings, never interrupts recording, and uses haptics only on the main thread.
@MainActor
enum HeyLifeCue {
    typealias Kind = HeyLifeCueRouter.Kind

    private static var router = HeyLifeCueRouter()
    private static var soundIDs: [Kind: SystemSoundID] = [:]
    private static var isNotificationSoundAllowed = true
    /// Live check for quiet ranges or active dictation (`SyncStore.isDictatingNow` / `LibraryStore.isQuietNow`).
    static var isQuietRange: (() -> Bool)?

    static func markPlayed(askID: UUID, kind: Kind) {
        router.markPlayed(askID: askID, kind: kind)
    }

    static func refreshNotificationSoundSetting() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        isNotificationSoundAllowed =
            settings.authorizationStatus != .denied && settings.soundSetting != .disabled
    }

    static func shouldAttachWakeSound(for ask: SpokenAskState, isFirst: Bool) -> Bool {
        router.shouldAttachWakeSound(
            for: ask,
            isFirst: isFirst,
            isInForeground: UIApplication.shared.applicationState == .active,
            context: currentContext(isOnMainThread: false)
        )
    }

    static func follow(_ ask: SpokenAskState?, isOnMainThread: Bool) {
        switch router.follow(ask, context: currentContext(isOnMainThread: isOnMainThread)) {
        case .silent:
            return
        case .haptic(.light):
            Haptics.play(.light)
        case .haptic(.error):
            Haptics.play(.error)
        case .sound(let kind):
            play(kind)
        }
    }

    private static func currentContext(isOnMainThread: Bool) -> HeyLifeCueRouter.Context {
        let isFocused =
            INFocusStatusCenter.default.authorizationStatus == .authorized
            && INFocusStatusCenter.default.focusStatus.isFocused == true
        // The session keeps its record category after deactivation. Only a live lease means the mic is open.
        let isRecording = AudioSessionOwner.shared.isRecording
        let isQuiet = isFocused || !isNotificationSoundAllowed || (isQuietRange?() == true)
        return HeyLifeCueRouter.Context(
            isOnMainThread: isOnMainThread,
            isQuiet: isQuiet,
            isRecording: isRecording
        )
    }

    private static func play(_ kind: Kind) {
        if let existing = soundIDs[kind] {
            AudioServicesPlaySystemSound(existing)
            return
        }
        guard let url = Bundle.main.url(forResource: kind.rawValue, withExtension: "caf") else { return }
        var id: SystemSoundID = 0
        guard AudioServicesCreateSystemSoundID(url as CFURL, &id) == kAudioServicesNoError else { return }
        soundIDs[kind] = id
        AudioServicesPlaySystemSound(id)
    }
}
