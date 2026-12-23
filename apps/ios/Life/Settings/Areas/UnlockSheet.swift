import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Unlock while it is paused: why, turning its switch off, and where to take it off the computer.
struct UnlockSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        let state = UnlockState.of(settings.value)
        VStack(spacing: Metrics.Spacing.l) {
            UnlockSheetLook(state: state, close: close)
            if case .paused(isOn: true, _) = state,
                let setting = settings.value?.setting(SettingsMap.unlockFromPhone)
            {
                SettingsLiveSwitch(setting: setting)
            }
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .task { await life.refreshSettings() }
    }
}
