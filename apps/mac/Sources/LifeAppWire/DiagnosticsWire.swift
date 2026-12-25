import Foundation

/// Allowlisted integration status summary for local `"Save diagnostics"` exports (never raw reasons or PII).
public struct DiagnosticsIntegrationSummary: Codable, Equatable, Sendable {
    public let id: String
    public let group: String?
    public let state: String
    public let missingFullDiskAccess: Bool
    public let needsSignIn: Bool
    public let isHomeserverMissing: Bool

    public init(
        id: String,
        group: String?,
        state: String,
        missingFullDiskAccess: Bool,
        needsSignIn: Bool,
        isHomeserverMissing: Bool
    ) {
        self.id = id
        self.group = group
        self.state = state
        self.missingFullDiskAccess = missingFullDiskAccess
        self.needsSignIn = needsSignIn
        self.isHomeserverMissing = isHomeserverMissing
    }
}

/// Allowlisted enum-only setup timeline record for local `"Save diagnostics"` exports.
public struct DiagnosticsEventRecord: Codable, Equatable, Sendable {
    public let at: String
    public let step: String
    public let operation: String?
    public let outcome: String?
    public let seconds: Int?

    public init(
        at: String,
        step: String,
        operation: String? = nil,
        outcome: String? = nil,
        seconds: Int? = nil
    ) {
        self.at = at
        self.step = step
        self.operation = operation
        self.outcome = outcome
        self.seconds = seconds
    }
}

/// Allowlisted setup summary payload written to `setup-summary.json` by local `"Save diagnostics"` exports.
public struct DiagnosticsSummary: Codable, Equatable, Sendable {
    public let schemaVersion: Int
    public let exportedAt: String
    public let platform: String
    public let appVersion: String
    public let osVersion: String
    public let started: Bool?
    public let phonePaired: Bool?
    public let currentStep: String?
    public let loginItemNeedsApproval: Bool
    public let supervisorFrozen: Bool
    public let activeFailureIds: [String]
    public let integrations: [DiagnosticsIntegrationSummary]

    public init(
        exportedAt: String,
        appVersion: String,
        osVersion: String,
        started: Bool?,
        phonePaired: Bool?,
        currentStep: String?,
        loginItemNeedsApproval: Bool,
        supervisorFrozen: Bool = false,
        activeFailureIds: [String],
        integrations: [DiagnosticsIntegrationSummary]
    ) {
        self.schemaVersion = 1
        self.exportedAt = exportedAt
        self.platform = "macos"
        self.appVersion = appVersion
        self.osVersion = osVersion
        self.started = started
        self.phonePaired = phonePaired
        self.currentStep = currentStep
        self.loginItemNeedsApproval = loginItemNeedsApproval
        self.supervisorFrozen = supervisorFrozen
        self.activeFailureIds = activeFailureIds
        self.integrations = integrations
    }
}
