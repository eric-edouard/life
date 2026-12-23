import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

extension SettingsView {
    /// The step at the computer a switch still waits for.
    func missingStep(of setting: Setting) -> MacStep? {
        SettingsMap.setupStep(of: setting.key).flatMap(macStep)
            .flatMap { $0.status.needsHim || $0.status == .waiting ? $0 : nil }
    }
}

/// A `SettingRow` that writes: his change shows at once and goes through `change_setting` (after "Are you sure?" when
/// its rules ask), then Life's read; a refusal shows Life's reason under it and the value goes back.
struct LiveSettingRow: View {
    let setting: Setting
    var look = SettingRow.Look.full
    var open: () -> Void = {}
    /// His defaults write one instruction after the shared confirmation, before showing the optimistic pick.
    var instruction: ((SettingValue) -> InstructionRequest?)?
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @State private var pending: SettingValue?
    @State private var failure: String?
    /// Counts his picks, so an older one of the same value is not taken for the newest.
    @State private var picks = 0

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            SettingRow(
                setting: setting, value: pending ?? setting.value, failure: failure, look: look, change: change,
                showInfo: { door?.open(.settingInfo($0)) }, open: open
            )
            .disabled(life.isOutOfReach)
            if let missingStep {
                SettingsFailure(text: "Setup not finished. Until then it does nothing.")
                ComputerStepButton(
                    step: missingStep.id, title: "Set up on your computer", isWaiting: missingStep.status == .waiting
                )
                .padding(.bottom, Metrics.Spacing.m)
            }
        }
        // An older pick landing while a newer one waits leaves the newer one shown.
        .onChange(of: setting.value) { _, now in if now == pending { pending = nil } }
    }

    /// The step at the computer that a switch he turned on still waits for.
    private var missingStep: MacStep? {
        setting.value.isOn ? settings?.value?.missingStep(of: setting) : nil
    }

    private func change(_ value: SettingValue) {
        let shown = value == .null ? setting.default : value
        guard shown != (pending ?? setting.value) else { return }
        if let instruction {
            // It replaces the line his last pick wrote, so that one has to land first.
            guard pending == nil, let request = instruction(value) else { return }
            (pending, failure) = (shown, nil)
            Task {
                failure = await life.applyOwnerInstruction(request)
                pending = nil
            }
        } else {
            door.change(setting, to: value) { confirmed in
                (pending, failure) = (shown, nil)
                picks += 1
                let mine = picks
                Task {
                    let save = await life.changeSetting(setting, to: value, confirmed: confirmed)
                    // A newer pick is on its way: this one's end says nothing about it.
                    guard mine == picks else { return }
                    (pending, failure) = (nil, save.refusal)
                }
            }
        }
    }
}
