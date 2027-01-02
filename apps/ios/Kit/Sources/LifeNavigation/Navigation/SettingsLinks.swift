/// The pages of Settings, by the name a link gives them
/// (`life://open?screen=settings/<name>`), each with the pages above it, so Back walks up as if he had come by hand.
/// Not here, for any app may send a link: a network's sign-in and another voice sample, which act as they open.
/// The same names are in `wire/settings/settings-links.json`, which tells Life's agents what they can link to.
public enum SettingsLinks {
    public static let pages: [String: [SettingsPath]] = {
        var pages: [String: [SettingsPath]] = [
            "all-settings": [.all],
            "developer": [.developer],
            "permissions": [.area(.phone), .more(.phone), .phone(.permissions)],
            "diagnostics": [.area(.phone), .more(.phone), .phone(.diagnostics)],
            "connection": [.area(.computer), .more(.computer), .phone(.connection)],
            "pair": [.area(.computer), .more(.computer), .phone(.connection), .phone(.pair)],
            "phone-backup": [.area(.computer), .phone(.phoneBackup)],
            "ai-usage/memory": [.area(.aiUsage), .ai(.memory)],
            "ai-usage/agents": [.area(.aiUsage), .ai(.agents)],
            "ai-usage/spending-limit": [.area(.aiUsage), .ai(.spendingLimit)],
            "ai-usage/limits": [.area(.aiUsage), .more(.aiUsage), .ai(.limits)],
            "ai-usage/models": [.area(.aiUsage), .more(.aiUsage), .ai(.models)],
            "automation/agents": [.area(.automation), .more(.automation), .agents],
            "automation/earlier-instructions": [.area(.automation), .more(.automation), .history],
            "computer/screen": [.area(.computer), .rememberedScreen],
            "computer/sleep": [.area(.computer), .computerSleep],
            "computer/setup": [.area(.computer), .more(.computer), .computerSetup],
            "computer/updates": [.area(.computer), .updates],
            "pendant/hey-life-practice": [.area(.pendant), .voiceRecognition, .ownerVoicePractice],
            "pendant/light": [.area(.pendant), .pendantLight],
            "pendant/live-voice": [.area(.pendant), .liveVoice],
            "pendant/speech-to-text": [.area(.pendant), .speechToText],
            "pendant/voice-recognition": [.area(.pendant), .voiceRecognition],
            "phone/chat-filters": [.area(.phone), .more(.phone), .chatFilters],
            "phone/chat-filters/new": [.area(.phone), .more(.phone), .chatFilters, .chatFilter(id: nil)],
            "phone/messaging-networks": [.area(.phone), .more(.phone), .messagingNetworks],
            "interruptions/message-notifications": [.area(.interruptions), .messageNotifications],
            "interruptions/sounds": [.area(.interruptions), .notificationSounds],
            "phone/text-size": [.area(.phone), .more(.phone), .textAndSpacing],
            "privacy/about-you": [.area(.privacy), .privacy(.aboutYou)],
            "privacy/connected-apps": [.area(.privacy), .privacy(.connectedApps)],
            "privacy/diagnostics": [.area(.privacy), .privacy(.diagnostics)],
            "privacy/google-accounts": [.area(.privacy), .privacy(.sources), .privacy(.googleAccounts)],
            "privacy/hidden": [.area(.privacy), .privacy(.hidden)],
            "privacy/other-sources": [.area(.privacy), .privacy(.sources), .privacy(.otherSources)],
            "privacy/receipts": [.area(.privacy), .more(.privacy), .privacy(.receipts)],
            "privacy/saved-logins": [.area(.security), .vault],
            "privacy/sources": [.area(.privacy), .privacy(.sources)],
            "security/vault": [.area(.security), .vault],
            "security/vault/logins": [.area(.security), .vault, .vaultPart(.logins)],
            "security/vault/cards": [.area(.security), .vault, .vaultPart(.cards)],
            "security/vault/computer-password": [.area(.security), .vault, .vaultPart(.computerPassword)],
            "security/vault/signed-in-sites": [.area(.security), .vault, .vaultPart(.sites)],
            "security/vault/1password": [.area(.security), .vault, .vaultPart(.onePassword)],
            "security/vault/sync": [.area(.security), .vault, .vaultPart(.sync)],
        ]
        for area in SettingsArea.allCases {
            pages[area.rawValue] = [.area(area)]
            if area == .security {
                pages["\(area.rawValue)/defaults"] = [.area(area), .defaults(area)]
            } else {
                pages["\(area.rawValue)/more"] = [.area(area), .more(area)]
                pages["\(area.rawValue)/defaults"] = [.area(area), .more(area), .defaults(area)]
            }
        }
        for part in ProfilePart.allCases {
            pages["privacy/about-you/\(part.rawValue)"] = [
                .area(.privacy), .privacy(.aboutYou), .profile(part),
            ]
        }
        return pages
    }()

    /// The pages that show one thing of many, by the name before its id. An id Life doesn't have opens the page, which
    /// says so.
    public static let listed: [String: @Sendable (String) -> SettingsPath] = [
        "automation/agents": { .agent($0) },
        "phone/chat-filters": { .chatFilter(id: $0) },
        "phone/messaging-networks": { .messagingNetwork($0) },
        // What Life's maker gets is Diagnostics' page, as on the map.
        "privacy/shared-with": { .privacy($0 == "developer" ? .diagnostics : .sharedWith($0)) },
    ]

    public static func path(of name: String) -> [SettingsPath]? {
        if let path = pages[name] { return path }
        for (list, page) in listed where name.hasPrefix(list + "/") && name.count > list.count + 1 {
            return (pages[list] ?? [.area(.privacy)]) + [page(String(name.dropFirst(list.count + 1)))]
        }
        return nil
    }
}
