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
        _ value: SettingValue, named name: String, life: LifeStore, door: OutsideThreadDoor,
        done: @escaping () -> Void = {}
    ) {
        let undo = life.settings.value?.setting(key).map { $0.isChanged ? $0.value : .null }
        write(value, life: life, door: door) {
            self.change = Change(words: "Using \(name) now.", undo: undo)
            done()
        }
    }

    func undo(life: LifeStore, door: OutsideThreadDoor) {
        guard let back = change?.undo else { return }
        write(back, life: life, door: door) { self.change = Change(words: "Back to how it was.", undo: nil) }
    }

    private func write(
        _ value: SettingValue, life: LifeStore, door: OutsideThreadDoor, done: @escaping () -> Void
    ) {
        guard !isBusy, let setting = life.settings.value?.setting(key) else { return }
        failure = nil
        Optional(door).change(setting, to: value) { confirmed in
            guard !self.isBusy else { return }
            self.isBusy = true
            Task {
                let failure = await life.changeSetting(setting, to: value, confirmed: confirmed)
                self.isBusy = false
                Motion.animate {
                    self.failure = failure
                    if failure == nil { done() }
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
        if let failure = change.failure { AIFailureLine(text: failure) }
    }
}

struct AIFailureLine: View {
    let text: String

    var body: some View {
        Text(text).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
    }
}
