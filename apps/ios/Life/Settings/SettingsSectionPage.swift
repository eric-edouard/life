import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// One section's settings, in the read's order, under its Mac steps and the parts Life gives beside its settings
/// (`SettingsSectionParts`); those only the phone's own page draws (`phone`, Messaging's networks) under them, out of
/// reach headed by that page's notice.
struct SettingsSectionPage: View {
    let id: String
    @Binding var path: [SettingsPath]
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<InstructionsView>.self) private var instructions

    var body: some View {
        let view = settings.value
        let isMessaging = id == MessagingSettings.section
        SettingsScroll(spacing: Metrics.Spacing.xl + Metrics.Spacing.xs) {
            if isMessaging {
                MessagingOutOfReach()
                MessagingSignIns()
            }
            if !isMessaging { setupSteps }
            SettingsSectionParts(id: id, isBefore: true, path: $path)
            // His defaults on Everything lead their section, written as his instructions.
            ForEach(instructions.value?.defaults?.filter { $0.section == id } ?? []) { row in
                LiveSettingRow(setting: row.setting, instruction: row.pick)
            }
            ForEach(
                // Read receipts and typing are per network: `MessagingSettings` draws them in each network's card.
                // Hidden from memory is per source: `YourDataRows` draws it on each source's row.
                view?.settings(in: id).filter { setting in
                    !ChatSignal.allCases.contains { $0.settingKey == setting.key }
                        && setting.key != HiddenSources.key
                        && isVisibleSetting(setting, view: view)
                } ?? []
            ) { setting in
                LiveSettingRow(setting: setting) { path.append(.value(setting.key)) }
            }
            SettingsSectionParts(id: id, isBefore: false, path: $path)
            if isMessaging {
                MessagingSettings()
                setupSteps
            }
        }
        .modifier(MessagingRefreshable(enabled: isMessaging))
        .navigationTitle(view?.sections.first { $0.id == id }?.title ?? "")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder private var setupSteps: some View {
        if let view = settings.value, let words = view.macStepWords, !view.macSteps(in: id).isEmpty {
            MacStepRows(steps: view.macSteps(in: id), words: words)
        }
    }
}

private struct MessagingRefreshable: ViewModifier {
    let enabled: Bool
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging

    func body(content: Content) -> some View {
        if enabled {
            content.refreshable {
                async let chats: Void = messaging.list.refresh()
                async let integrations: Void = life.refreshIntegrations()
                _ = await (chats, integrations)
            }
        } else {
            content
        }
    }
}
