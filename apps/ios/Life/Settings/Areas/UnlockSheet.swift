import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Setting up Unlock, in one place: one tap turns it on, sends this iPhone's key and opens the computer's own password
/// step; then the code both show, until the computer agrees.
struct UnlockSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var isBusy = false
    /// Why his tap stopped, and where it stood: said only while it still stands there.
    @State private var failure: (why: String, at: UnlockState)?
    /// How many times the step opened on the computer from here.
    @State private var opened = 0

    /// The computer's password prompt stays up five minutes: looking stops a little after it.
    private static let looks = 120
    private static let gap = Duration.seconds(3)

    var body: some View {
        let state = UnlockState.now(settings.value)
        UnlockSheetLook(
            state: state, hasOpened: opened > 0, isBusy: isBusy, isOutOfReach: life.isOutOfReach,
            failure: failure?.at == state ? failure?.why : nil,
            setUp: { setUp(again: $0) }
        ) {
            if let setting = settings.value?.setting(SettingsMap.unlockFromPhone) {
                SettingsLiveSwitch(setting: setting)
            }
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .onChange(of: state) { _, now in if failure?.at != now { failure = nil } }
        .task(id: look(state)) { await watch(state) }
    }

    /// Changes when a look begins or ends: 0 while the computer has nothing to answer.
    private func look(_ state: UnlockState) -> Int {
        switch state {
        case .approveOnComputer: opened + 1
        case .broken: opened
        default: 0
        }
    }

    /// Reads once, then again while the computer waits for its password. The sheet closing ends it.
    private func watch(_ state: UnlockState) async {
        _ = await life.rereadUnlock()
        guard look(state) > 0 else { return }
        for _ in 0..<Self.looks {
            do { try await Task.sleep(for: Self.gap) } catch { return }
            _ = await life.rereadUnlock()
        }
    }

    private func setUp(again: Bool) {
        (isBusy, failure) = (true, nil)
        Task {
            if let why = await life.setUpUnlock(again: again) {
                failure = (why, UnlockState.now(settings.value))
            } else {
                opened += 1
            }
            isBusy = false
        }
    }
}
