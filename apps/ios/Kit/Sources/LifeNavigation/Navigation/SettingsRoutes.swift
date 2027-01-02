import Foundation
import LifeWire

/// One of Settings' eight areas: what the first screen draws, each with its page.
public enum SettingsArea: String, CaseIterable, Hashable, Sendable {
    case pendant, phone, computer, interruptions, automation, privacy, security
    case aiUsage = "ai-usage"

    public var title: String {
        switch self {
        case .pendant: "Pendant"
        case .phone: "Phone"
        case .computer: "Computer"
        case .interruptions: "Interruptions"
        case .automation: "Automation"
        case .aiUsage: "AI usage"
        case .privacy: "Privacy"
        case .security: "Security"
        }
    }
}

/// A page of the Privacy area.
public enum PrivacyPart: Hashable, Sendable {
    case sources, googleAccounts, otherSources, aboutYou, connectedApps, receipts, diagnostics, hidden
    /// One Google account Life uses, as the list showed it.
    case googleAccount(GoogleAccount)
    /// What one recipient of his data gets, by its id.
    case sharedWith(String)
    /// Whose Life can ask his; one of them, and what the two asked each other, by its id.
    case connectedLives
    case connectedLife(String)
    case connectedLifeHistory(String)
}

/// A pushed page keeps its own tapped source until the native back transition ends.
public struct SettingsStep: Hashable, Sendable {
    public let page: SettingsPath
    public let zoomFrom: String?

    public init(_ page: SettingsPath, zoomFrom: String? = nil) {
        self.page = page
        self.zoomFrom = zoomFrom
    }
}

public enum PhonePage: String, Hashable, CaseIterable, Sendable {
    case permissions, connection, diagnostics, pair
    case phoneBackup = "phone-backup"

}

public enum ProfilePart: String, CaseIterable, Hashable, Sendable {
    case called, about, goals, mayKeep, languages

}

public enum SettingsPlace: Hashable, Sendable {
    case phone(PhonePage)
    /// A messaging network's reconnect page, by its source (a sign-in fix's Sign in on this phone).
    case reconnectNetwork(String)
    case setting(String)

    public init(_ raw: String) {
        self = PhonePage(rawValue: raw).map(Self.phone) ?? .setting(raw)
    }
}

/// A page of AI usage under its own.
public enum AIPage: Hashable, Sendable { case memory, agents, spendingLimit, limits, models }

/// One part of Your Vault, pushed under `.vault`.
public enum VaultPart: String, CaseIterable, Hashable, Sendable {
    case logins, cards, computerPassword, sites, onePassword, sync
}

/// A page Settings pushes.
public enum SettingsPath: Hashable, Sendable {
    case area(SettingsArea)
    /// An area's settings under its one choice.
    case more(SettingsArea)
    /// What he changed in an area, each with its way back.
    case defaults(SettingsArea?)
    case ai(AIPage)
    /// Every setting, A to Z.
    case all
    case developer
    /// One of `read_settings`' sections this app has no area for.
    case section(String)
    /// A setting typed or with parts, on its own page, by its key.
    case value(String)
    case phone(PhonePage)
    /// Exceptions and instructions he replaced or ended.
    case history
    /// Editable response preferences (Personality, Replies).
    case preferences
    /// One preference's detail view, by its server key (`personality`, `format`).
    case preference(String)
    case learnedSkill(String)
    case codes
    case vault
    case vaultPart(VaultPart)
    case updates
    case ownerVoice
    /// The same setup, straight to its recording: he asked for another sample.
    case ownerVoiceRecording
    /// The same setup, straight to its practice.
    case ownerVoicePractice
    case voiceRecognition
    /// What the pendant's light means.
    case lightGuide
    /// How bright it is.
    case pendantLight
    /// A new phone, or another pendant.
    case pendantChange
    case speechToText, recordingPrivacy, newVoices
    case textAndSpacing
    case profile(ProfilePart)
    /// One of Privacy's pages.
    case privacy(PrivacyPart)
    /// A registered agent's page, by its id.
    case agent(String)
    /// Reconnect a signed-out messaging bridge from this phone.
    case reconnectNetwork(source: String, label: String)
    /// A chat filter's page, by its id; nil: the page that adds one.
    case chatFilter(id: String?)
    /// When the computer may sleep.
    case computerSleep
    /// Remember the screen: today as marks, a time to forget, the apps he excludes.
    case rememberedScreen
    /// Computer's settings and pages under its picture, as pictures: its More.
    case connectionAndSetup
    /// The steps that finish at the computer, its permissions among them.
    case computerSetup
    case messagingNetworks
    /// Per-network incoming message notifications and group notification default.
    case messageNotifications
    /// What each kind of notification, app, person and chat plays.
    case notificationSounds
    /// One of them, with the sounds to choose from.
    case notificationSound(SoundPlace)
    /// One messaging network, by its source.
    case messagingNetwork(String)
    case chatFilters
    /// Who works for him.
    case agents
    /// Full connection details: addresses, individual checks, forget.
    case connectionDetails
    /// Edit one goal by its 1-based number, or nil to add a new goal.
    case goalEdit(Int?)
    /// Pick a language by name to add to his profile.
    case addLanguage
    /// Installed plugins list.
    case plugins
    /// One generic plugin page by plugin id.
    case plugin(String)
    /// Who he talks with live, how it sounds, and its key.
    case liveVoice
    /// The voices of the one he talks with.
    case liveVoiceVoices
    #if DEBUG
        /// The capture dump, from Diagnostics.
        case captureDump
    #endif
}

/// A subject an instruction holds on, fixed when a matter or chat adds one: its scope and the name it reads as.
public struct InstructionScope: Hashable, Sendable {
    public let scope: String
    public let name: String
    public init(scope: String, name: String) { (self.scope, self.name) = (scope, name) }
}
