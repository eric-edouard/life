/// The pages of Settings no setting's key leads to, by the name a link gives them
/// (`life://open?screen=settings/<name>`), each with the pages above it, so Back walks up as if he had come by hand.
/// The same names are in `wire/settings/settings-links.json`, which tells Life's agents what they can link to.
public enum SettingsLinks {
    public static let pages: [String: [SettingsPath]] = {
        var pages: [String: [SettingsPath]] = [
            "all-settings": [.all],
            "ai-usage/memory": [.area(.aiUsage), .ai(.memory)],
            "ai-usage/agents": [.area(.aiUsage), .ai(.agents)],
            "ai-usage/spending-limit": [.area(.aiUsage), .ai(.spendingLimit)],
            "ai-usage/limits": [.area(.aiUsage), .more(.aiUsage), .ai(.limits)],
            "ai-usage/models": [.area(.aiUsage), .more(.aiUsage), .ai(.models)],
            "automation/agents": [.area(.automation), .more(.automation), .agents],
            "automation/earlier-instructions": [.area(.automation), .more(.automation), .history],
            "computer/sleep": [.area(.computer), .computerSleep],
            "computer/setup": [.area(.computer), .computerSetup],
            "computer/updates": [.area(.computer), .updates],
            "pendant/hey-life-practice": [.area(.pendant), .voiceRecognition, .ownerVoice],
            "pendant/speech-to-text": [.area(.pendant), .speechToText],
            "pendant/voice-recognition": [.area(.pendant), .voiceRecognition],
            "phone/chat-filters": [.area(.phone), .more(.phone), .chatFilters],
            "phone/messaging-networks": [.area(.phone), .more(.phone), .messagingNetworks],
            "phone/text-size": [.area(.phone), .more(.phone), .textAndSpacing],
            "privacy/about-you": [.area(.privacy), .privacy(.aboutYou)],
            "privacy/connected-apps": [.area(.privacy), .privacy(.connectedApps)],
            "privacy/diagnostics": [.area(.privacy), .privacy(.diagnostics)],
            "privacy/other-sources": [.area(.privacy), .privacy(.sources), .privacy(.otherSources)],
            "privacy/receipts": [.area(.privacy), .privacy(.receipts)],
            "privacy/saved-logins": [.area(.privacy), .vault],
            "privacy/sources": [.area(.privacy), .privacy(.sources)],
        ]
        for area in SettingsArea.allCases { pages["\(area.rawValue)/more"] = [.area(area), .more(area)] }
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
        "privacy/shared-with": { .privacy(.sharedWith($0)) },
    ]

    static func path(of name: String) -> [SettingsPath]? {
        if let path = pages[name] { return path }
        for (list, page) in listed where name.hasPrefix(list + "/") && name.count > list.count + 1 {
            return (pages[list] ?? [.area(.privacy)]) + [page(String(name.dropFirst(list.count + 1)))]
        }
        return nil
    }
}
