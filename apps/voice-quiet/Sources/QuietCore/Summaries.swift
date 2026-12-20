import Foundation

/// The subscription the summaries run on, and the helper's sign-in to it: ChatGPT through Codex, or Claude through
/// Claude Code. Shared by the helper (its calls and its `--setup-*` flags).
public enum Summaries {
    /// Resolution mode for selecting the Codex executable in the Mac voice helper.
    public enum CodexCallMode: Equatable, Sendable {
        /// Reads `<VOICE_CODEX_ROOT>/active.json` (or an explicit root), stages `<root>/versions/<sha256>/codex`
        /// into a private `0700`/`0500` directory, independently verifies Mach-O, SHA-256 digest and Apple OpenAI
        /// Developer ID signature, and (for model calls) runs the standalone Swift loopback isolation probe.
        case managed(root: String? = nil, stagingRoot: String? = nil)
    }

    /// Typed resolution outcome for Mac voice Codex calls and sign-in.
    public enum CodexCallResolution: Error, Equatable, Sendable {
        /// No Codex installation found.
        case missingCli(String)
        /// Executable ready to launch (staged path when verified).
        case ready(String)
        /// Staging into Life's private directory failed.
        case stageFailed(String)
        /// Binary failed standalone Swift zero-tool isolation verification for the requested model/config.
        case unsupportedCli(String)
        /// Binary failed native format, permissions, or Apple Developer ID signature verification.
        case untrustedCli(String)
    }

    static let folder = FileManager.default.homeDirectoryForCurrentUser
        .appending(path: "Library/Application Support/Life/voice-quiet")

    static func codexHome() throws -> URL { try selectedHome(in: folder.deletingLastPathComponent()) }

    /// `codex login` with `codexLoginEnvironment` signed the helper's own Codex login in.
    public static var codexSignedIn: Bool {
        guard let home = try? codexHome(), (try? checkHome(home)) != nil else { return false }
        return FileManager.default.fileExists(atPath: home.appending(path: "auth.json").path)
    }

    /// `codex login` in the browser, into the helper's own home: the subscription's login, never an API key's.
    public static let codexLogin = ["login"]
    public static var codexLoginEnvironment: [String: String] {
        get throws {
            let home = try codexHome()
            try checkHome(home)
            return ["CODEX_HOME": home.path]
        }
    }

    /// The login's home, the owner's only.
    public static func makeCodexHome() throws {
        try FileManager.default.createDirectory(
            at: codexHome(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    }

    /// The token `claude setup-token` printed, as pasted: one word, or nil.
    public static func claudeToken(_ pasted: String) -> String? {
        let token = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
        return token.isEmpty || token.contains(where: \.isWhitespace) ? nil : token
    }

    /// The LaunchAgent's PATH is minimal, so the CLI is looked for where its installers put it.
    public static func claudeBinary() -> String? {
        [
            FileManager.default.homeDirectoryForCurrentUser.appending(path: ".local/bin/claude").path,
            "/opt/homebrew/bin/claude", "/usr/local/bin/claude",
        ].first(where: FileManager.default.isExecutableFile(atPath:))
    }

    private static func mapCodexFailure(_ rejection: CodexTrust.Rejection) -> CodexCallResolution {
        switch rejection.code {
        case .stageFailed:
            return .stageFailed("Codex staging failed: \(rejection.detail)")
        case .digestMismatch:
            return .untrustedCli(
                "Managed Codex failed SHA-256 digest verification (\(rejection.detail)). Reinstall Codex in Life → Settings."
            )
        case .untrustedSignature:
            return .untrustedCli(
                "Managed Codex failed OpenAI Apple signature verification (\(rejection.detail)). Reinstall Codex in Life → Settings."
            )
        case .invalidManifest:
            return .untrustedCli(
                "Managed Codex manifest is invalid (\(rejection.detail)). Reinstall Codex in Life → Settings."
            )
        case .worldWritable, .wrongArch, .wrongFormat:
            return .untrustedCli(
                "Managed Codex failed executable verification (\(rejection.detail)). Reinstall Codex in Life → Settings."
            )
        case .missing:
            return .missingCli(
                "Managed Codex is not installed (\(rejection.detail)). Install Codex in Life → Settings."
            )
        }
    }

    private static func resolveManagedStaged(
        mode: CodexCallMode,
        environment: [String: String],
        stageManaged: ((String?, String?) -> Result<CodexTrust.StagedBinary, CodexTrust.Rejection>)?
    ) -> Result<CodexTrust.StagedBinary, CodexCallResolution> {
        switch mode {
        case let .managed(explicitRoot, stagingRoot):
            let root: String? = explicitRoot ?? environment["VOICE_CODEX_ROOT"]
            let result: Result<CodexTrust.StagedBinary, CodexTrust.Rejection> =
                stageManaged?(root, stagingRoot)
                ?? CodexTrust.stageManagedBinary(root: root, stagingRoot: stagingRoot)
            return result.mapError(mapCodexFailure)
        }
    }

    /// Resolves and independently verifies the managed Codex executable for browser login (`--setup-codex`).
    public static func resolveCodexForLogin(
        mode: CodexCallMode = .managed(),
        environment: [String: String] = ProcessInfo.processInfo.environment,
        stageManaged: ((String?, String?) -> Result<CodexTrust.StagedBinary, CodexTrust.Rejection>)? = nil
    ) -> CodexCallResolution {
        switch resolveManagedStaged(mode: mode, environment: environment, stageManaged: stageManaged) {
        case let .success(staged): return .ready(staged.stagedPath)
        case let .failure(resolution): return resolution
        }
    }

    /// Resolves and independently verifies the managed Codex executable for a voice model call.
    public static func resolveCodexForCall(
        model: String,
        effort: String?,
        mode: CodexCallMode = .managed(),
        environment: [String: String] = ProcessInfo.processInfo.environment,
        stageManaged: ((String?, String?) -> Result<CodexTrust.StagedBinary, CodexTrust.Rejection>)? = nil,
        verify: ((CodexTrust.StagedBinary, String, String?) -> CodexTrust.VerificationReport)? = nil
    ) -> CodexCallResolution {
        switch resolveManagedStaged(mode: mode, environment: environment, stageManaged: stageManaged) {
        case let .failure(resolution):
            return resolution
        case let .success(staged):
            let report: CodexTrust.VerificationReport =
                verify?(staged, model, effort)
                ?? CodexTrust.verifyIsolation(staged: staged, model: model, effort: effort)
            if report.isPassed { return .ready(staged.stagedPath) }
            return .unsupportedCli("Codex CLI failed isolation verification for \(model): \(report.detail)")
        }
    }
}
