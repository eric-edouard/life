import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// A `read_settings` section this app has no area for: its settings as Life sends them, so none is ever out of reach.
struct SettingsSectionPage: View {
    let id: String
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    var body: some View {
        let view = settings.value
        SettingsPageScaffold(title: view?.sections.first { $0.id == id }?.title ?? "Settings", ask: .home) {
            if let view {
                if let words = view.macStepWords, !view.macSteps(in: id).isEmpty {
                    MacStepRows(steps: view.macSteps(in: id), words: words)
                }
                let place = onboarding?.pendantPlace ?? .none
                ForEach(view.settings(in: id).filter { isVisibleSetting($0, view: view, place: place) }) { setting in
                    let rowID = zoomID(zoomScope, setting.key)
                    LiveSettingRow(setting: setting) { door.openSettings(.value(setting.key), zoom: .from(rowID)) }
                        .pageZoomSource(rowID)
                }
            } else {
                ReadWait(state: settings[""])
            }
        }
    }
}
