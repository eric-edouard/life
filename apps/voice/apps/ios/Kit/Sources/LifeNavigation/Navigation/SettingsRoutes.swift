import Foundation

public enum PhonePage: String, Hashable, CaseIterable, Sendable {
    case permissions, connection, diagnostics, pair
    case phoneBackup = "phone-backup"

}

public enum ProfilePart: String, CaseIterable, Hashable, Sendable {
    case called, about, goals, mayKeep, languages

}

public enum SettingsPlace: Hashable, Sendable {
    case phone(PhonePage)
    case setting(String)
    /// A new instruction on one subject, its scope fixed (a matter's or a chat's Add rule).
    case newInstruction(InstructionScope)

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
    /// An instruction opened by its id; nil: a new one, on Everything unless its scope is given.
    case instruction(String?, InstructionScope? = nil)
    case history
    case textAndSpacing
    case profile(ProfilePart)
    /// A registered agent's page, by its id.
    case agent(String)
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
