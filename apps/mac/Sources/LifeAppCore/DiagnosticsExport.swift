import Foundation
import LifeAppWire
import LifeWire

/// Builds a strictly allowlisted local-only diagnostic archive (`setup-summary.json` + enum-only `setup-events.json`)
/// for macOS `"Copy diagnostics…"`. Never reads or bundles raw `life-*.log` files, stdout/stderr, paths, emails,
/// phones, tokens, URLs, or error message strings.
public enum DiagnosticsExport {
    public struct IntegrationSummary: Codable, Equatable, Sendable {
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

    public struct EventRecord: Codable, Equatable, Sendable {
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

    public struct Summary: Codable, Equatable, Sendable {
        public let schemaVersion: Int
        public let exportedAt: String
        public let platform: String
        public let appVersion: String
        public let osVersion: String
        public let started: Bool?
        public let phonePaired: Bool?
        public let currentStep: String?
        public let loginItemNeedsApproval: Bool
        public let activeFailureIds: [String]
        public let integrations: [IntegrationSummary]

        public init(
            exportedAt: String,
            appVersion: String,
            osVersion: String,
            started: Bool?,
            phonePaired: Bool?,
            currentStep: String?,
            loginItemNeedsApproval: Bool,
            activeFailureIds: [String],
            integrations: [IntegrationSummary]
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
            self.activeFailureIds = activeFailureIds
            self.integrations = integrations
        }
    }

    private static func sanitizeToken(_ raw: String) -> String? {
        guard !raw.isEmpty, raw.count <= 64 else { return nil }
        let ok: Bool = raw.unicodeScalars.allSatisfy { scalar in
            (scalar >= "A" && scalar <= "Z")
                || (scalar >= "a" && scalar <= "z")
                || (scalar >= "0" && scalar <= "9")
                || scalar == ":" || scalar == "." || scalar == "_" || scalar == "-"
        }
        return ok ? raw : nil
    }

    /// Builds a strictly allowlisted summary from raw snapshot fields (dropping `Failure.reason`, `Integration.why`,
    /// `Integration.name`, and any non-token identifiers).
    public static func makeSummary(
        started: Bool?,
        phonePaired: Bool?,
        loginItemNeedsApproval: Bool,
        failureIds: [String],
        integrations: [Integration],
        currentStep: SetupStep? = nil,
        appVersion: String? = nil,
        osVersion: String? = nil,
        now: Date = Date()
    ) -> Summary {
        let bundleVersion: String =
            appVersion
            ?? (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev")
        let macOS: String = osVersion ?? ProcessInfo.processInfo.operatingSystemVersionString
        let safeFailures: [String] = failureIds.compactMap(sanitizeToken)
        let rows: [IntegrationSummary] = integrations.compactMap { row -> IntegrationSummary? in
            guard let id = sanitizeToken(row.id) else { return nil }
            return IntegrationSummary(
                id: id,
                group: row.group.rawValue,
                state: row.state.rawValue,
                missingFullDiskAccess: row.isMissingFullDiskAccess,
                needsSignIn: row.needsSignIn == true,
                isHomeserverMissing: row.isHomeserverMissing == true
            )
        }
        return Summary(
            exportedAt: now.ISO8601Format(),
            appVersion: bundleVersion,
            osVersion: macOS,
            started: started,
            phonePaired: phonePaired,
            currentStep: currentStep?.rawValue,
            loginItemNeedsApproval: loginItemNeedsApproval,
            activeFailureIds: safeFailures,
            integrations: rows
        )
    }

    /// Writes `setup-summary.json` and `setup-events.json` into a clean zip archive in `directory` (never any raw logs).
    @discardableResult
    public static func writeArchive(
        to directory: URL,
        summary: Summary,
        events: [EventRecord],
        now: Date = Date()
    ) throws -> URL {
        let fm: FileManager = .default
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        let staging: URL = fm.temporaryDirectory.appending(path: "life-diag-\(UUID().uuidString)")
        try fm.createDirectory(at: staging, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: staging) }

        let safeEvents: [EventRecord] = events.compactMap { event -> EventRecord? in
            guard let step = sanitizeToken(event.step) else { return nil }
            let operation: String? = event.operation.flatMap(sanitizeToken)
            let outcome: String? = event.outcome.flatMap(sanitizeToken)
            if event.operation != nil && operation == nil { return nil }
            if event.outcome != nil && outcome == nil { return nil }
            return EventRecord(
                at: event.at,
                step: step,
                operation: operation,
                outcome: outcome,
                seconds: event.seconds
            )
        }
        let encoder: JSONEncoder = .init()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(summary).write(
            to: staging.appending(path: "setup-summary.json"), options: .atomic)
        try encoder.encode(safeEvents).write(
            to: staging.appending(path: "setup-events.json"), options: .atomic)

        let stamp: String = now.ISO8601Format()
            .replacingOccurrences(of: ":", with: "-")
        let destination: URL = directory.appending(path: "Life-diagnostics-\(stamp).zip")
        if fm.fileExists(atPath: destination.path) {
            try fm.removeItem(at: destination)
        }

        let proc: Process = .init()
        proc.executableURL = URL(filePath: "/usr/bin/ditto")
        proc.arguments = ["-c", "-k", "--norsrc", staging.path, destination.path]
        try proc.run()
        proc.waitUntilExit()
        guard proc.terminationStatus == 0 else {
            throw ExportError.archiveFailed(proc.terminationStatus)
        }
        return destination
    }

    public enum ExportError: Error, Equatable, Sendable {
        case archiveFailed(Int32)
    }
}

extension Supervisor {
    /// Snapshots strictly allowlisted diagnostic state from this supervisor (never raw reasons, logs, or PII).
    public func diagnosticsSummary(
        currentStep: SetupStep? = nil,
        appVersion: String? = nil,
        osVersion: String? = nil,
        now: Date = Date()
    ) -> DiagnosticsExport.Summary {
        DiagnosticsExport.makeSummary(
            started: info?.started,
            phonePaired: info?.phonePaired,
            loginItemNeedsApproval: loginItemNeedsApproval,
            failureIds: failures.map(\.id),
            integrations: integrations,
            currentStep: currentStep,
            appVersion: appVersion,
            osVersion: osVersion,
            now: now
        )
    }
}
