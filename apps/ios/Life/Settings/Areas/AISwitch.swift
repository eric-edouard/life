import LifeReadState
import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// Moves the memory or the agents to another AI account, with one way back. It never goes back by itself.
@Observable final class AISwitch {
    struct Change: Equatable {
        let words: String
        /// What Undo sends: the value before, null when it was Life's default. Nil after an Undo.
        let undo: SettingValue?
    }

    private let key: String
    private(set) var isBusy = false
    private(set) var change: Change?
    private(set) var failure: String?

    init(_ key: String) { self.key = key }

    func use(
        _ value: SettingValue, named name: String, canUndo: Bool = true, acceptsRetention: String? = nil,
        life: LifeStore, door: OutsideThreadDoor,
        done: @escaping () -> Void = { /* nothing */  }
    ) {
        let undo = canUndo ? life.settings.value?.setting(key).map { $0.isChanged ? $0.value : .null } : nil
        write(value, acceptsRetention: acceptsRetention, life: life, door: door) {
            self.change = Change(words: "Using \(name) now.", undo: undo)
            done()
        }
    }

    /// "Keep using it" on a paused model: accepts that model alone and changes no choice.
    func keepUsing(_ pause: OpenRouterPause, life: LifeStore) {
        guard !isBusy else { return }
        (failure, isBusy) = (nil, true)
        Task {
            let save = await life.changeSettings([], acceptsRetention: pause.model, under: key)
            self.isBusy = false
            Motion.animate {
                self.failure = save.refusal
                if save == .saved { self.change = Change(words: "Life can use \(pause.name) now.", undo: nil) }
            }
        }
    }

    func undo(life: LifeStore, door: OutsideThreadDoor) {
        guard let back = change?.undo else { return }
        write(back, acceptsRetention: nil, life: life, door: door) {
            self.change = Change(words: "Back to how it was.", undo: nil)
        }
    }

    private func write(
        _ value: SettingValue, acceptsRetention: String?, life: LifeStore, door: OutsideThreadDoor,
        done: @escaping () -> Void
    ) {
        guard !isBusy, let setting = life.settings.value?.setting(key) else { return }
        failure = nil
        // Tapping "Use <model>" on a marked model is the confirmation: no second warning.
        if let acceptsRetention {
            isBusy = true
            Task {
                let save = await life.changeSetting(
                    setting, to: value, confirmed: true, acceptsRetention: acceptsRetention)
                self.isBusy = false
                Motion.animate {
                    self.failure = save.refusal
                    if save == .saved { done() }
                }
            }
            return
        }
        Optional(door).change(setting, to: value) { confirmed in
            guard !self.isBusy else { return }
            self.isBusy = true
            Task {
                let save = await life.changeSetting(setting, to: value, confirmed: confirmed)
                self.isBusy = false
                Motion.animate {
                    self.failure = save.refusal
                    if save == .saved { done() }
                }
            }
        }
    }
}

/// What the switch did, with Undo, or Life's reason it didn't.
struct AISwitchResult: View {
    let change: AISwitch
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if let done = change.change {
            HStack(spacing: Metrics.Spacing.m) {
                Text(done.words).font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                if done.undo != nil {
                    GlassKey(title: "Undo", isDisabled: change.isBusy || life.isOutOfReach) {
                        change.undo(life: life, door: door)
                    }
                    .accessibilityIdentifier(AID.settingsUndo)
                }
            }
            .appears()
        }
        SettingsFailure(text: change.failure)
    }
}
