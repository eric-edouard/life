import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

struct SettingsSectionPage: View {
    @Environment(CaptureStore.self) private var capture
    let id: String
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life

    var body: some View {
        let view = life.settings.value
        let isMessaging = id == MessagingSettings.section
        SettingsScroll(spacing: Metrics.Spacing.xl + Metrics.Spacing.xs) {
            if isMessaging { MessagingOutOfReach() }
            if let view, let words = view.macStepWords, !view.macSteps(in: id).isEmpty {
                MacStepRows(steps: view.macSteps(in: id), words: words)
            }
            SettingsSectionParts(id: id, isBefore: true, path: $path)
            // His defaults on Everything lead their section, written as his instructions.
            ForEach(life.instructions.value?.defaults?.filter { $0.section == id } ?? []) { row in
                LiveSettingRow(setting: row.setting, instruction: row.pick)
            }
            ForEach(
                view?.settings(in: id).filter {
                    !$0.rules.contains(.phone)
                        && isVisibleSetting(
                            $0, view: view, isOmi: (capture.status.deviceKind ?? CaptureStore.pairedKind) == .omi)
                } ?? []
            ) { setting in
                LiveSettingRow(setting: setting) { path.append(.value(setting.key)) }
            }
            SettingsSectionParts(id: id, isBefore: false, path: $path)
            if isMessaging { MessagingSettings() }
        }
        .navigationTitle(view?.sections.first { $0.id == id }?.title ?? "")
        .navigationBarTitleDisplayMode(.inline)
    }
}
