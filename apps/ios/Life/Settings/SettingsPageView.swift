import LifeNavigation
import LifeUI
import SwiftUI

/// A page Settings pushes, by its path: the one switch, for Settings in its sheet and pushed on a tab's stack.
struct SettingsPageView: View {
    let page: SettingsPath
    @Binding var path: [SettingsPath]
    /// Leaves as its holder does: the sheet closes whole, a pushed page goes back.
    let close: () -> Void

    var body: some View {
        switch page {
        case .section(let id): SettingsSectionPage(id: id, path: $path)
        case .value(let key): SettingValuePage(key: key)
        case .phone(let phonePage): phonePage.view { path.append(.phone($0)) }
        case .instructions: InstructionsPage(path: $path)
        case .instruction(let scope):
            SettingsScroll {
                PreferenceEditor(line: nil, fixed: scope) { close() }
            }.navigationTitle(GlanceCopy.instructions)
        case .history: InstructionsHistoryPage()
        case .vault: VaultPage()
        case .updates: UpdatesPage()
        case .ownerVoice: OwnerVoicePage()
        case .textAndSpacing: TextAndSpacingPage()
        case .profile(let part): ProfilePage(part: part)
        case .agent(let id): AgentPage(id: id)
        case .reconnectNetwork(let source, let label): NetworkReconnectPage(source: source, label: label)
        case .chatFilter(let id): ChatFilterPage(id: id)
        #if DEBUG
            case .captureDump: CaptureDump()
        #endif
        }
    }
}
