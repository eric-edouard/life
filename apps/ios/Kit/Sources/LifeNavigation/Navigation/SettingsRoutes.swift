import Foundation

public enum PhonePage: String, Hashable, CaseIterable, Sendable {
    case permissions, connection, diagnostics, pair
    case phoneBackup = "phone-backup"

}

public enum ProfilePart: String, CaseIterable, Hashable, Sendable {
    case called, about, goals, mayKeep, languages

}

public enum SettingsPlace: Hashable, Sendable {
    /// A new instruction on one subject, its scope fixed (a matter's or a chat's Add rule).
    case newInstruction(InstructionScope)
    case phone(PhonePage)
    /// A messaging network's reconnect page, by its source (a sign-in fix's Sign in on this phone).
    case reconnectNetwork(String)
    case setting(String)
    case ownerVoice

    public init(_ raw: String) {
        self = PhonePage(rawValue: raw).map(Self.phone) ?? .setting(raw)
    }
}

/// A page Settings pushes.
public enum SettingsPath: Hashable, Sendable {
    case section(String)
    /// A setting typed or with parts, on its own page, by its key.
    case value(String)
    case phone(PhonePage)
    case instructions
    case instruction(InstructionScope)
    case history
    case vault
    case updates
    case ownerVoice
    case textAndSpacing
    case profile(ProfilePart)
    /// A registered agent's page, by its id.
    case agent(String)
    /// Reconnect a signed-out messaging bridge from this phone.
    case reconnectNetwork(source: String, label: String)
    /// A chat filter's page, by its id; nil: the page that adds one.
    case chatFilter(id: String?)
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
