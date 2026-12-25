import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// A setting typed, picked from a list or with parts, on its own page: its name and "i", then its editor by control
/// kind; a value with parts reads as its lines (changed through Ask Life).
struct SettingValuePage: View {
    let key: String
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var text = ""
    @State private var loadedText = ""
    @State private var day = Date()

    /// A date setting's day, in his zone: the day he picked, never UTC's.
    static var dayStyle: Date.ISO8601FormatStyle { .init(timeZone: .current).year().month().day() }

    var body: some View {
        let setting = settings.value?.setting(key)
        SettingsScroll {
            if let setting, key == SettingsMap.history {
                HistoryPicker(setting: setting)
            } else if let setting {
                LiveSettingEditor(setting: setting, text: $text, day: $day)
            }
            SkipSetupStep(place: .page(.value(key)))
        }
        .navigationTitle(setting?.label ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { load(setting, force: true) }
        // A Reset, or a change from elsewhere, shows its value in the field and the calendar without wiping text typed
        // while a save is in flight (#4800).
        .onChange(of: setting?.value) { load(setting, force: false) }
    }

    private func load(_ setting: Setting?, force: Bool) {
        let nextText = setting.flatMap { Setting.words($0.value) } ?? ""
        if force || text == loadedText || text == nextText {
            text = nextText
        }
        loadedText = nextText
        day = setting?.value.text.flatMap { try? Date($0, strategy: Self.dayStyle) } ?? Date()
    }
}
