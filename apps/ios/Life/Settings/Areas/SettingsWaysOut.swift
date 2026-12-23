import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What he can say no to from the first screen. Each is a setting he already has, changed, with Undo.
enum LeftOut {
    /// Never set up, it can't be turned on by an Undo: his choice is forgotten, and he is asked again.
    case backup(isStopped: Bool)
    case source(String, name: String)
    /// "I don't need this" on a setup step that has its own switches.
    case step(SetupStep, switches: [String])
}

extension LifeStore {
    /// The setting itself changed, then said in a toast whose Undo puts it back. Nil, or why it couldn't be.
    func leaveOut(_ what: LeftOut) async -> String? {
        let keys: [String]
        let said: String
        let off: (SettingValue) -> SettingValue
        let back: (SettingValue) -> SettingValue
        switch what {
        case .backup(let isStopped):
            (keys, said) = (["backup"], "Backup is off")
            (off, back) = ({ _ in .bool(false) }, { _ in isStopped ? .bool(true) : .null })
        case .source(let source, let name):
            (keys, said) = (["sources"], "Life stopped using \(name)")
            (off, back) = (
                { $0.with(.string(source), isIn: false) }, { $0.with(.string(source), isIn: true) }
            )
        case .step(let step, let switches):
            keys = switches
            said =
                step.id == FinishStep.neverSleep.rawValue
                ? "Your computer can sleep. Life pauses with it."
                : "Skipped: \(step.name). It stays in Computer setup."
            (off, back) = ({ _ in .bool(false) }, { _ in .bool(true) })
        }
        let changed = keys.compactMap { settings.value?.setting($0) }
        guard changed.count == keys.count else { return SettingSaves.unread }
        for setting in changed {
            let saved = await changeSetting(setting, confirmed: true, by: off)
            guard saved == .saved else { return saved.refusal }
        }
        let subject = Toast.Subject.notice("settings-\(keys.joined(separator: "-"))")
        let undo = Toast.Action(label: GlanceCopy.undo) { [toasts] in
            toasts.withdraw(subject)
            Task {
                for setting in changed {
                    if let why = await self.changeSetting(setting, confirmed: true, by: back).refusal {
                        toasts.post(
                            Toast(mark: .alert, title: "Undo didn’t work", more: why), about: subject,
                            stay: .seconds(DraftTaps.undoSeconds))
                    }
                }
                await self.refreshIntegrations()
            }
        }
        toasts.post(
            Toast(mark: .settings, title: said, action: undo), about: subject, stay: .seconds(DraftTaps.undoSeconds))
        await refreshIntegrations()
        return nil
    }
}

extension OutsideThreadDoor {
    func confirmNoBackup(isStopped: Bool, then act: @escaping () -> Void) {
        open(
            .confirm(
                isStopped
                    ? .init(
                        title: "Turn off backup?",
                        message: "If your computer breaks, everything in Life that wasn’t copied is lost.",
                        action: "Turn off", isDestructive: true, act: act)
                    : .init(
                        title: "Go without a backup?",
                        message: "If your computer breaks, everything in Life is lost.", action: "Go without",
                        isDestructive: true, act: act)))
    }

    func confirmStopUsing(_ name: String, then act: @escaping () -> Void) {
        open(
            .confirm(
                .init(
                    title: "Stop using \(name)?",
                    message:
                        "Life no longer reads or sends \(name) messages. What it already knows stays. Turn it on again in Data sources.",
                    action: "Stop using it", isDestructive: true, act: act)))
    }
}

/// On an item's own page, while its reminder is off: the way to have it back on the first screen.
struct RemindAgain: View {
    /// `SettingsAlert.id`s, or setup's.
    let ids: [String]
    /// "When backup stops".
    let about: String
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()

    var body: some View {
        let away = ids.filter { reminders.isAway($0, now: .now) }
        // The soonest of them: this row stands for them all.
        if let back = away.compactMap({ reminders.back($0, now: .now) }).min() {
            SettingsFactRow(
                title: back == .distantFuture ? "You won’t be reminded" : "Reminder \(back.moment)",
                detail: about, isFlagged: false
            ) {
                GlassKey(title: "Remind me", isDisabled: false) {
                    Motion.animate { away.forEach { reminders.remindAgain($0) } }
                }
                .accessibilityIdentifier(AID.settingsRemindAgain)
            }
        }
    }
}
