import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// Ask Life's settings block (`LifeBlock.settings`): the settings its `keys` name, as the Settings screen draws them
/// (`LiveSettingRow`, from `read_settings`), and the phone's own pages it names as rows that open them. No keys: a row
/// to Settings.
struct SettingsAnswerBlock: View {
    let keys: [String]?
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var scope: UUID = .init()

    var body: some View {
        let places = (keys ?? []).map(SettingsPlace.init)
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            ForEach(places, id: \.self) { place in
                switch place {
                case .setting(let key):
                    if let setting = settings.value?.setting(key) {
                        let id: String = zoomID(scope, key)
                        LiveSettingRow(setting: setting) {
                            door?.openPage(place, in: settings.value, zoom: .from(id))
                        }
                        .pageZoomSource(id)
                    }
                case .phone(let page):
                    opens(page.title, icon: page.symbol, place)
                case .reconnectNetwork:
                    EmptyView()
                }
            }
            if keys?.isEmpty ?? true { opens(GlanceCopy.settings, icon: "gearshape", nil) }
        }
        .task { if settings.value == nil { await settingsActions.refreshSettings() } }
    }

    private func opens(_ title: String, icon: String, _ place: SettingsPlace?) -> some View {
        let id: String = zoomID(scope, title)
        return Button {
            if let place {
                door?.openPage(place, in: settings.value, zoom: .from(id))
            } else {
                door?.open(.settings(.root(nil)), zoom: .from(id))
            }
        } label: {
            Row(title: title, icon: icon) { RowValue() }.contentShape(.rect)
        }
        .buttonStyle(.plain)
        .pageZoomSource(id)
    }
}
