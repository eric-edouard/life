import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Setting up Unlock, in one place: one tap turns it on, sends this iPhone's key and opens the computer's own password
/// step; then `FinishAtComputer`, until the computer agrees.
struct UnlockSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var isBusy = false
    /// Why his tap stopped, and where it stood: said only while it still stands there.
    @State private var failure: (why: String, at: UnlockState)?

    var body: some View {
        let state = UnlockState.now(settings.value)
        let shown = failure?.at == state ? failure?.why : nil
        VStack(spacing: Metrics.Spacing.l) {
            if isAtTheComputer(state) {
                FinishAtComputer(step: .unlock, isBusy: isBusy, onDone: close)
                SettingsFailure(text: shown)
            } else {
                UnlockSheetLook(
                    state: state, isLocked: isLocked, isBusy: isBusy, isOutOfReach: life.isOutOfReach, failure: shown
                ) { act in
                    switch act {
                    case .setUp: setUp(again: false)
                    case .unlock: unlock()
                    case .close: close()
                    }
                }
            }
            if state.offersSetUpAgain {
                UnlockKeep(isBusy: isBusy, isOutOfReach: life.isOutOfReach, setUpAgain: { setUp(again: true) }) {
                    if let setting = settings.value?.setting(SettingsMap.unlockFromPhone) {
                        SettingsLiveSwitch(setting: setting)
                    }
                }
            } else if case .paused(isOn: true, _) = state,
                let setting = settings.value?.setting(SettingsMap.unlockFromPhone)
            {
                // Paused with his switch still on: he can turn it off.
                SettingsLiveSwitch(setting: setting)
            }
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .onChange(of: state) { was, now in
            if failure?.at != now { failure = nil }
            if case .approveOnComputer = was, now == .ready { Haptics.play(.success) }
        }
        .task { _ = await life.rereadUnlock() }
    }

    private var isLocked: Bool { settings.value?.hostUnlock?.isLocked == true }

    /// The computer has the key and its password is what is missing; repairing a half install, once its window is open.
    private func isAtTheComputer(_ state: UnlockState) -> Bool {
        switch state {
        case .approveOnComputer: true
        case .broken(code: .some): settings.value?.macStep(FinishStep.unlock.rawValue)?.status == .waiting
        default: false
        }
    }

    private func setUp(again: Bool) {
        (isBusy, failure) = (true, nil)
        Task {
            if let why = await life.setUpUnlock(again: again) { failure = (why, UnlockState.now(settings.value)) }
            isBusy = false
        }
    }

    private func unlock() {
        (isBusy, failure) = (true, nil)
        Task {
            switch await life.unlockHostOutcome() {
            case .unlocked: close()
            case .cancelled: break
            case .failed(let why): failure = (why, UnlockState.now(settings.value))
            }
            isBusy = false
        }
    }
}
