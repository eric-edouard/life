import LifeThreadState
import LifeNavigation
import LifeSettingsMeta
import LifeWire

/// One line of All settings and of a search: a setting, or a page with no setting of its own.
struct SettingsFind: Identifiable {
    enum Target: Hashable { case setting(String), path(SettingsPath), computerScreen, pairPendant, newPhone }

    var id: Target { target }
    let title: String
    let detail: String?
    let target: Target
    /// Other words it is found by.
    var also: [String] = []

    /// The title from its first letter or figure, so "“Hey Life” questions" sits under H.
    private var sortWords: Substring { title.drop { !$0.isLetter && !$0.isNumber } }
    /// The letter it is listed under.
    var letter: String { sortWords.first.map { $0.uppercased() } ?? "" }

    var accessibilityID: String? { if case .setting(let key) = target { AID.settingsRow(key) } else { nil } }

    /// The pages no setting leads to.
    private static let pages: [SettingsFind] =
        places + [
            page(
                "AI usage", .aiUsage, .area(.aiUsage),
                ["AI", "AI accounts", "Backup AI", "Plenty of AI left", "Limits"]),
            page("Agents", .automation, .agents, ["Run agents", "AI accounts"]),
            SettingsFind(
                title: "Preferences", detail: "How Life replies", target: .path(.preferences),
                also: ["Personality", "Replies", "Tone", "Format", "Voice", "Style"]),
            page("Earlier instructions", .automation, .history, ["History", "Instructions"]),
            page("Text size and spacing", .phone, .textAndSpacing, ["Text and spacing", "Font", "Size"]),
            SettingsFind(
                title: NewPhoneStage.name, detail: SettingsArea.phone.title, target: .newPhone,
                also: ["Change phones", "Switch phone", "Pair a phone", "Pairing code", "QR code"]),
            page("Permissions", .phone, .phone(.permissions), ["This phone allows"]),
            page("Connection", .computer, .phone(.connection), ["Server", "Offline"]),
            page("Diagnostics", .phone, .phone(.diagnostics), ["Log", "Report a problem"]),
            page("Recordings on this phone", .phone, .phone(.phoneBackup), ["Backup", "Phone backup"]),
            page("Voice recognition", .pendant, .voiceRecognition, ["Your voice", "Hey Life"]),
            page(
                "Recording privacy", .pendant, .recordingPrivacy,
                ["Whose voices are kept?", "What is kept?", "Words only"]),
            page("Live voice", .pendant, .liveVoice, ["ChatGPT", "Gemini", "Talk out loud", "Conversation"]),
            page(LightGuide.title, .pendant, .lightGuide, ["Pendant light", "LED", "Blinking"]),
            page(
                PendantChangePage.title, .pendant, .pendantChange, ["Replace this pendant", "New pendant", "New phone"]),
            page("Hey Life", .pendant, .ownerVoice, ["Practice", "Instant feedback", "Voice setup"]),
            page("Pair with your computer", .computer, .phone(.pair), ["Pairing code"]),
            SettingsFind(
                title: "See my computer", detail: "Its screen, to tap and type from here", target: .computerScreen,
                also: ["Remote control", "Computer’s screen"]),
            page(SettingsArea.computer.placeTitle, .computer, .connectionAndSetup, ["More"]),
            page("Computer sleep", .computer, .computerSleep, ["Sleep", "Stay awake"]),
            page(
                "Remember the screen", .computer, .rememberedScreen,
                ["Computer screen", "Screen history", "Forget", "Exclude an app"]),
            page(
                "Computer setup", .computer, .computerSetup, ["Steps on the computer", "macOS permissions"]),
            page("Messaging networks", .phone, .messagingNetworks, ["Sign in", "Reconnect", "Draft notifications"]),
            page(
                "Message notifications", .interruptions, .messageNotifications,
                ["Messages", "Group chats", "WhatsApp", "Telegram", "iMessage"]),
            page("Chat filters", .phone, .chatFilters, ["Keep out of my list"]),
            page("Updates", .computer, .updates, ["Computer updates", "iPhone updates", "TestFlight", "Version"]),
            page(
                "Codes and passwords", .security, .codes,
                ["Gate", "Door", "Wi-Fi", "Recovery phrase", "Codes recovery key"]),
            page(
                "Your Vault", .security, .vault,
                ["Vault", "Passwords", "Saved logins", "Keychain"]),
            page(
                "Logins", .security, .vaultPart(.logins),
                ["Password", "Username", "Sign in", "Import", "Bring logins", "Website"]),
            page(
                "Payment cards", .security, .vaultPart(.cards),
                ["Credit card", "Debit card", "Visa", "Mastercard", "Expiry", "Pay"]),
            page(
                "Computer password", .security, .vaultPart(.computerPassword),
                DestinationCopy.vaultComputerPasswordAlso),
            page(
                "Signed-in sites", .security, .vaultPart(.sites),
                ["Stay signed in", "Sessions", "Sign out", "Cookies", "Websites"]),
            page(
                "1Password", .security, .vaultPart(.onePassword),
                ["op", "Service account", "Token", "Password manager"]),
            page(
                "Sync", .security, .vaultPart(.sync),
                ["Recovery key", "Vault key", "Rotate", "Reset", "New phone", "Other device"]),
            page("About you", .privacy, .privacy(.aboutYou), ["Profile", "Goals", "Languages", "You"]),
            page(
                "Connected apps", .security, .privacy(.connectedApps),
                ["Paired apps", "Connect an app", "Pairing code"]),
            page(
                "Google accounts", .privacy, .privacy(.googleAccounts),
                ["Gmail", "Add an account", "Sign in", "Remove an account"]),
            page(
                "Connected Lives", .privacy, .privacy(.connectedLives),
                ["Connect a Life", "Ask me first", "Answer directly", "Invite", "Instructions"]),
            page("Security", .security, .area(.security), ["Hey Life", "Voice", "Face ID", "Unlock", "Logins"]),
            page("Data sharing", .privacy, .area(.privacy), ["Who sees what?", "Other services"]),
            SettingsFind(
                title: "Developer", detail: "For building and testing Life", target: .path(.developer),
                also: ["Component gallery", "Developer tools"]),
        ]

    /// Each area's named place; Computer's is a page of its own above, Security has no More page.
    private static let places: [SettingsFind] = SettingsArea.allCases
        .filter { $0 != .computer && $0 != .security }
        .map { area in
            page(area.placeTitle, area, .more(area), ["More"])
        }

    private static func page(_ title: String, _ area: SettingsArea, _ path: SettingsPath, _ also: [String])
        -> SettingsFind
    {
        SettingsFind(title: title, detail: area.title, target: .path(path), also: also)
    }

    static func pages(of area: SettingsArea) -> [SettingsFind] { pages.filter { $0.detail == area.title } }

    /// Pendant-only pages excluded when the owner has chosen "No pendant".
    private static let pendantOnlyPaths: Set<SettingsPath> = [
        .voiceRecognition, .lightGuide, .ownerVoice, .recordingPrivacy, .pendantChange,
    ]

    private static let addPendant = SettingsFind(
        title: "Pair a pendant", detail: nil, target: .pairPendant,
        also: ["Add a pendant", "Pendant", "Omi", "Limitless"])

    /// Everything Settings holds, A to Z. Developer's settings show once Developer is on; `includesDeveloper` finds
    /// them anyway.
    static func all(
        in view: SettingsView?, includesDeveloper: Bool, pendantState: PendantState? = nil
    ) -> [SettingsFind] {
        let state = pendantState ?? (view?.phone.hasNoPendant == true ? .absent : .paired)
        let hasPendant = state != .absent
        let settings = (view?.settings ?? []).filter {
            $0.isVisible(hasPendant: hasPendant)
        }.compactMap {
            setting -> SettingsFind? in
            let home = SettingsMap.home(of: setting.key, in: setting.section)
            guard home != .developer || includesDeveloper else { return nil }
            let detail: String
            if home == .developer {
                detail = "Developer"
            } else if !hasPendant && home.area == .pendant {
                detail = SettingsArea.computer.title
            } else {
                detail = home.area.title
            }
            return SettingsFind(
                title: setting.label, detail: detail,
                target: .setting(setting.key))
        }
        let visiblePages: [SettingsFind] =
            hasPendant
            ? pages
            : pages.compactMap { item in
                if case .path(let path) = item.target {
                    if case .more(.pendant) = path { return nil }
                    if pendantOnlyPaths.contains(path) { return nil }
                }
                if case .path(.area(.security)) = item.target {
                    return SettingsFind(
                        title: item.title, detail: item.detail, target: item.target,
                        also: ["Face ID", "Unlock", "Logins"])
                }
                return item
            } + [addPendant]
        return (settings + visiblePages).sorted {
            $0.sortWords.localizedCaseInsensitiveCompare($1.sortWords) == .orderedAscending
        }
    }

    static func matches(
        _ words: String, in view: SettingsView?, pendantState: PendantState? = nil
    ) -> [SettingsFind] {
        let tokens = GlobalSearch.tokens(of: words)
        return all(in: view, includesDeveloper: true, pendantState: pendantState).filter { item in
            Self.isAvailableOnPlatform(item.target)
                && item.names(in: view).contains { GlobalSearch.matches($0, tokens: tokens) }
        }
    }

    /// Every name it is found by.
    func names(in view: SettingsView?) -> [String] {
        guard case .setting(let key) = target else { return [title] + also }
        return [title] + also + (view?.setting(key)?.searchedNames ?? [])
    }
}
