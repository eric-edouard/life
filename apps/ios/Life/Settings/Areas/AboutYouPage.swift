import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Who he told Life he is, and what Life writes about him and his people.
struct AboutYouPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(title: "About you", ask: .privacy) {
            if let view = settings.value {
                SettingsGroupTitle(title: "Profile", isFirst: true)
                if let profile = view.profile {
                    ForEach(ProfilePart.allCases, id: \.self) { part in
                        SettingsRowButton(
                            title: part.title, detail: summary(part, profile),
                            id: AID.settingsSection("privacy.profile.\(part.rawValue)")
                        ) { door.openSettings(.profile(part)) }
                    }
                } else {
                    Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
                }
                SettingGroups(groups: SettingsMap.groups(of: .aboutYou, in: view.settings))
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task { await life.refreshSettings() }
    }

    private func summary(_ part: ProfilePart, _ profile: ProfileSummary) -> String {
        if part == .goals, !profile.goals.isEmpty {
            return profile.goals.count == 1 ? "1 goal" : "\(profile.goals.count) goals"
        }
        return part.summary(profile) ?? SettingRow.notSet
    }
}

#if DEBUG
    #Preview("About you") { PrivacyPreview { AboutYouPage() } }
    #Preview("About you, long") { PrivacyPreview(.long) { AboutYouPage() } }
    #Preview("About you, empty") { PrivacyPreview(.empty) { AboutYouPage() } }
    #Preview("About you, unknown") { PrivacyPreview(.unknown) { AboutYouPage() } }
#endif
