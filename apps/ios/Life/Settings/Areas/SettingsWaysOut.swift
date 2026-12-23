import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What he can say no to from the first screen. Each is a setting he already has, changed, with Undo.
enum LeftOut {
    case backup
    case source(String, name: String)
}

extension LifeStore {
    /// The setting itself changed, then said in a toast whose Undo puts it back. Nil, or why it couldn't be.
    func leaveOut(_ what: LeftOut) async -> String? {
        let keys: [String]
        let said: String
        let off: (SettingValue) -> SettingValue
        let back: (SettingValue) -> SettingValue
        switch what {
        case .backup:
            (keys, said) = (["backup"], "Backup is off")
            (off, back) = ({ _ in .bool(false) }, { _ in .bool(true) })
        case .source(let source, let name):
            (keys, said) = (["sources"], "Life stopped using \(name)")
            (off, back) = (
                { $0.with(.string(source), isIn: false) }, { $0.with(.string(source), isIn: true) }
            )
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

    /// "I don't need this": Life stops offering the step, on every phone, with Undo. Nil, or why it couldn't be.
    func skip(_ step: SetupStep) async -> String? {
        if let why = await skipSetupStep(step.id) { return why }
        let subject = Toast.Subject.notice("setup-\(step.id)")
        // Life says itself what asks for it again.
        let undo = settings.value?.setupSteps?.first { $0.id == step.id }?.undo.map { change in
            Toast.Action(label: GlanceCopy.undo) { [toasts] in
                toasts.withdraw(subject)
                Task {
                    if let why = await self.undoSkip(change) {
                        toasts.post(
                            Toast(mark: .alert, title: "Undo didn’t work", more: why), about: subject,
                            stay: .seconds(DraftTaps.undoSeconds))
                    }
                }
            }
        }
        toasts.post(
            Toast(mark: .settings, title: "Skipped: \(step.label)", action: undo), about: subject,
            stay: .seconds(DraftTaps.undoSeconds))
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
                title: SettingsReminders.words(until: back, now: .now),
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

/// "I don't need this", where a setup step is solved: each one still to do there that Life can do without, with Undo.
struct SkipSetupStep: View {
    let place: SettingsFix.Landing
    var onSkip: () -> Void = { /* the row goes with its step */  }
    @Environment(LifeStore.self) private var life: LifeStore?
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var leaving: String?
    @State private var failure: String?

    var body: some View {
        let steps = SetupStep.skippable(at: place, in: settings?.value, phone: onboarding?.setupFacts ?? [:])
        if !steps.isEmpty {
            VStack(spacing: Metrics.Spacing.m) {
                ForEach(steps) { step in
                    // A page about more than the step says which one.
                    if steps.count > 1 || place == .page(.computerSetup) {
                        SettingsRowWords(title: step.label, detail: step.gain, isFlagged: false)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    Button("I don’t need this") { ask(step) }
                        .buttonStyle(.pill(.quiet, isBusy: leaving == step.id))
                        .disabled(leaving != nil || life?.isOutOfReach == true)
                        .accessibilityLabel("I don’t need this: \(step.label)")
                        .accessibilityIdentifier(AID.settingsSetupSkip)
                }
                SettingsFailure(text: failure)
            }
        }
    }

    private func ask(_ step: SetupStep) {
        if step.id == FinishStep.backup.rawValue {
            door?.confirmNoBackup(isStopped: false) { skip(step) }
        } else {
            skip(step)
        }
    }

    private func skip(_ step: SetupStep) {
        (leaving, failure) = (step.id, nil)
        Task {
            failure = await life?.skip(step)
            leaving = nil
            if failure == nil { onSkip() }
        }
    }
}
