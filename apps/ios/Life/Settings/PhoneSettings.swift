import Capture
import FieldDictation
import LifeMessaging
import LifeUI
import LifeWire
import OwnerSettings
import SwiftUI

/// His phone's own settings (Life's `phone.*`), carried out from each read of `read_settings`: the appearance, haptics, how
/// Messaging lists his chats, the Pendant's warnings and "no pendant" where the phone keeps them, the light sent to
/// the Pendant. Life holds them; the phone writes one only through `change_setting`, coordinated by
/// `PhoneSettingsCoordinator` so overlapping uploads never resend `noPendant` or drop the latest read (#2922).
@MainActor enum PhoneSettings {
    /// The keys whose picks made on the phone before Life held them went up, each once: a key Life holds later
    /// goes up on its own.
    private static let movedKeysKey = "phoneSettingsMovedKeys"
    /// Set by the builds that moved every key but how the chat list groups chats at once.
    private static let firstMoveKey = "phoneSettingsMoved"
    /// His "no pendant" pick Life hasn't taken yet (it was out of reach): it goes again, never overwritten by a read.
    private static let noPendantUnsentKey = "noPendantUnsent"

    private static var coordinator = PhoneSettingsCoordinator(
        movedKeys: storedMoved,
        noPendantUnsent: UserDefaults.standard.bool(forKey: noPendantUnsentKey)
    )
    /// Targets from the most recent `apply`, used to flush deferred carry-out once an in-flight upload completes.
    private static var targets: (life: LifeStore, capture: CaptureStore, onboarding: OnboardingStore)?
    /// Guards the one-shot reset of `phone.dictation` back to `apple` on Life after a Voice-only pairing change.
    private static var isRevokingHostOnLife: Bool = false

    /// Each pick of his in the chat list's menu, counted: only the newest is written, once the one before is done.
    private static var rowsPicks = 0
    private static var rowsWrite: Task<Void, Never>?

    static func apply(
        _ view: SettingsView, life: LifeStore, sync: SyncStore, capture: CaptureStore, onboarding: OnboardingStore
    ) {
        if let origin = life.pairedOrigin, let client = life.pairedClientID {
            NotificationWording.save(
                view.notificationWording,
                origin: origin, client: client, defaults: AppGroup.defaults)
        }
        targets = (life, capture, onboarding)
        let outcome: PhoneDictationMode.ReadOutcome = PhoneDictationMode.applyRead(
            phone: view.phone,
            for: PhoneDictationMode.Pairing(
                lifeOrigin: life.pairedOrigin?.absoluteString,
                lifeClientID: life.pairedClientID,
                voiceServerID: sync.pairedServerID),
            coordinator: &coordinator,
            in: .standard)
        if outcome.shouldResetHostOnLife, !isRevokingHostOnLife {
            isRevokingHostOnLife = true
            Task {
                _ = await life.changePhoneSettings(
                    to: PhoneSettingValues(dictation: .appleOnDevice), onlyUnset: false)
                isRevokingHostOnLife = false
            }
        }
        run(outcome.action, life: life, capture: capture, onboarding: onboarding)
    }

    private static var storedMoved: Set<String> {
        if let keys = UserDefaults.standard.stringArray(forKey: movedKeysKey) { return Set(keys) }
        let first = Set(PhoneSettingValues.keys).subtracting(["phone.messagingRows", "phone.dictation"])
        return UserDefaults.standard.bool(forKey: firstMoveKey) ? first : []
    }

    /// His "By person" or "By app" in the chat list: shown at once and written to Life; refused, the list goes back and
    /// a toast says why.
    static func pickMessagingRows(_ rows: MessagingRows, life: LifeStore) {
        let was = MessagingRows.kept()
        guard rows != was else { return }
        keep(rows, life: life)
        rowsPicks += 1
        let (pick, before) = (rowsPicks, rowsWrite)
        rowsWrite = Task {
            await before?.value
            guard pick == rowsPicks else { return }
            let why = await life.changePhoneSettings(to: PhoneSettingValues(messagingRows: rows), onlyUnset: false)
            guard pick == rowsPicks else { return }
            rowsWrite = nil
            let held = life.settings.value?.phone.messagingRows
            guard held != rows else { return }
            keep(held ?? was, life: life)
            life.toasts.post(
                Toast(mark: .alert, title: "Not saved", detail: why), about: .notice("messagingRows"),
                stay: .seconds(5))
        }
    }

    /// Kept on the phone too, the shape the chat list starts in; both lists take it on.
    private static func keep(_ rows: MessagingRows, life: LifeStore) {
        UserDefaults.standard.set(rows.rawValue, forKey: MessagingRows.key)
        Task { await life.messaging.show(by: rows) }
    }

    /// His tap on "no pendant" (or "I have one after all"), kept on the phone and written to Life.
    static func setNoPendant(_ hasNone: Bool, life: LifeStore) {
        let upload = coordinator.beginNoPendant(hasNone)
        UserDefaults.standard.set(coordinator.noPendantUnsent, forKey: noPendantUnsentKey)
        if let upload { uploadNoPendant(upload, life: life) }
    }

    private static func uploadNoPendant(_ hasNone: Bool, life: LifeStore) {
        let pick = PhoneSettingValues(hasNoPendant: hasNone)
        Task {
            let why = await life.changePhoneSettings(to: pick, onlyUnset: false)
            // Refused, Life's value wins; out of reach, it goes again on the next read.
            let accepted = why == nil || life.whyOutOfReach == nil
            let next = coordinator.finishNoPendant(accepted: accepted)
            UserDefaults.standard.set(coordinator.noPendantUnsent, forKey: noPendantUnsentKey)
            if case .uploadNoPendant(let queued) = next {
                uploadNoPendant(queued, life: life)
            } else if let targets {
                run(next, life: targets.life, capture: targets.capture, onboarding: targets.onboarding)
            }
        }
    }

    private static func run(
        _ action: PhoneSettingsCoordinator.Action, life: LifeStore, capture: CaptureStore, onboarding: OnboardingStore
    ) {
        switch action {
        case .none:
            break
        case .uploadFirstMove(let unmoved):
            let picks = local(onboarding: onboarding).only(unmoved)
            Task {
                let why = await life.changePhoneSettings(to: picks, onlyUnset: true)
                // Out of reach, it tries again on the next read; refused, Life's values win.
                let accepted = why == nil || life.whyOutOfReach == nil
                if accepted { UserDefaults.standard.set(PhoneSettingValues.keys, forKey: movedKeysKey) }
                run(
                    coordinator.finishFirstMove(accepted: accepted),
                    life: life, capture: capture, onboarding: onboarding
                )
            }
        case .uploadNoPendant(let hasNone):
            uploadNoPendant(hasNone, life: life)
        case .carryOut(let work):
            carryOut(work, life: life, capture: capture, onboarding: onboarding)
        }
    }

    private static func carryOut(
        _ work: PhoneSettingsCoordinator.CarryOut, life: LifeStore, capture: CaptureStore, onboarding: OnboardingStore
    ) {
        let phone = work.phone
        if let appearance = phone.appearance.map(Appearance.init), appearance != Appearance.stored {
            UserDefaults.standard.set(appearance.rawValue, forKey: Appearance.key)
        }
        Haptics.keep(phone.isHapticsOn)
        // A read asked before his newest pick landed never takes it back.
        if rowsWrite == nil, let rows = phone.messagingRows, rows != MessagingRows.kept() { keep(rows, life: life) }
        let alerts = Settings.shared.alerts
        if let percent = phone.pendantBatteryWarning, percent != alerts.lowBatteryWarning {
            Settings.shared.alerts.lowBatteryWarning = percent
        }
        if let used = phone.pendantStorageWarning, used != alerts.storageFullWarning {
            Settings.shared.alerts.storageFullWarning = used
        }
        if work.shouldSendNoPendant {
            setNoPendant(onboarding.record.hasNoPendant, life: life)
        } else if let hasNone = phone.hasNoPendant, hasNone != onboarding.record.hasNoPendant {
            onboarding.setNoPendant(hasNone, writesToLife: false)
        }
        capture.wantedLight =
            phone.isPendantLightOff == true ? .off : phone.pendantLight.flatMap(LightBrightness.init(rawValue:))
    }

    /// What the phone holds now, as Life's values. `dictation` stays nil: host upload is opt-in per pairing from Life's
    /// Settings, never migrated up from a prior pairing's local cache.
    private static func local(onboarding: OnboardingStore) -> PhoneSettingValues {
        let alerts = Settings.shared.alerts
        return PhoneSettingValues(
            appearance: PhoneSettingValues.Appearance(rawValue: Appearance.stored.rawValue.lowercased()),
            dictation: nil,
            messagingRows: MessagingRows.kept(), pendantLight: Settings.shared.lightBrightnessLevel,
            pendantBatteryWarning: alerts.lowBatteryWarning,
            pendantStorageWarning: alerts.storageFullWarning, hasNoPendant: onboarding.record.hasNoPendant)
    }
}
