import CryptoKit
import Foundation
import Synchronization
import Testing

@testable import QuietCore

extension CodexTrustTests {
    internal struct PinnedCodexOutcome: Sendable {
        internal let managedBinaryPath: String
        internal let loginRes: Summaries.CodexCallResolution
        internal let callRes: Summaries.CodexCallResolution
        internal let probeReport: CodexTrust.VerificationReport?
    }

    /// Runs the full pinned signed Codex staging, Apple signature verification, and loopback isolation probe once per
    /// test process so both managed-resolution and zero-tool probe tests assert on the exact same real run without
    /// copying, hashing, verifying, and launching the 235 MB binary twice.
    internal enum PinnedCodexFixture {
        private static let privateDirPermissions: Int = 0o700
        private static let privateExecPermissions: Int = 0o500
        private static let cached: Mutex<PinnedCodexOutcome?> = .init(nil)

        internal static func binaryURL() -> URL {
            #if arch(arm64)
                let vendor: String = "codex-darwin-arm64/vendor/aarch64-apple-darwin"
            #else
                let vendor: String = "codex-darwin-x64/vendor/x86_64-apple-darwin"
            #endif
            let repoRoot: URL = .init(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../")
            return repoRoot.appending(path: "node_modules/@openai/\(vendor)/bin/codex").standardizedFileURL
        }

        private static func sha256Hex(_ data: Data) -> String {
            SHA256.hash(data: data).map { byte in String(format: "%02x", byte) }.joined()
        }

        internal static func runOnce() throws -> PinnedCodexOutcome? {
            try cached.withLock { existing in
                if let existing { return existing }
                guard let outcome: PinnedCodexOutcome = try Self.execute() else { return nil }
                existing = outcome
                return outcome
            }
        }

        private static func execute() throws -> PinnedCodexOutcome? {
            let fixtureBinary: URL = Self.binaryURL()
            guard FileManager.default.fileExists(atPath: fixtureBinary.path) else { return nil }

            CodexTrust.clearCaches()
            let managedRoot: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-real-")
            let stagingRoot: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-real-stage-")
            defer {
                try? FileManager.default.removeItem(at: managedRoot)
                try? FileManager.default.removeItem(at: stagingRoot)
            }

            let sha: String = Self.sha256Hex(try Data(contentsOf: fixtureBinary, options: .mappedIfSafe))
            let versionDir: URL = managedRoot.appending(path: "versions/\(sha)")
            try FileManager.default.createDirectory(
                at: versionDir, withIntermediateDirectories: true,
                attributes: [.posixPermissions: Self.privateDirPermissions])
            let managedBinary: URL = versionDir.appending(path: "codex")
            try FileManager.default.copyItem(at: fixtureBinary, to: managedBinary)
            try FileManager.default.setAttributes(
                [.posixPermissions: Self.privateExecPermissions], ofItemAtPath: managedBinary.path)
            try Data(#"{"active":{"version":"fixture","sha256":"\#(sha)"},"model":"gpt-6.1-sol"}"#.utf8)
                .write(to: managedRoot.appending(path: "active.json"))

            let env: [String: String] = ["VOICE_CODEX_ROOT": managedRoot.path]
            let loginRes: Summaries.CodexCallResolution = Summaries.resolveCodexForLogin(
                mode: .managed(stagingRoot: stagingRoot.path), environment: env)
            var probeReport: CodexTrust.VerificationReport?
            let verify: (CodexTrust.StagedBinary, String, String?) -> CodexTrust.VerificationReport = {
                staged, model, effort in
                let report: CodexTrust.VerificationReport = CodexTrust.verifyIsolation(
                    staged: staged, model: model, effort: effort)
                probeReport = report
                return report
            }
            let callRes: Summaries.CodexCallResolution = Summaries.resolveCodexForCall(
                model: "gpt-6.1-sol", effort: "low", mode: .managed(stagingRoot: stagingRoot.path),
                environment: env, verify: verify)
            return PinnedCodexOutcome(
                managedBinaryPath: managedBinary.path,
                loginRes: loginRes,
                callRes: callRes,
                probeReport: probeReport)
        }
    }

    @Suite(.serialized)
    internal struct CodexTrustManagedTests {
        private static let privateDirPermissions: Int = 0o700
        private static let privateExecPermissions: Int = 0o500
        private static let worldWritablePermissions: Int = 0o777
        private static let worldWritableFilePermissions: Int = 0o666

        private static func sha256Hex(_ data: Data) -> String {
            SHA256.hash(data: data).map { byte in String(format: "%02x", byte) }.joined()
        }

        private static func writeManagedInstall(
            in root: URL,
            version: String,
            binaryData: Data,
            manifestSha256: String? = nil,
            model: String? = nil
        ) throws -> (sha256: String, binaryPath: String) {
            let files: FileManager = .default
            let actualSha: String = Self.sha256Hex(binaryData)
            let recordedSha: String = manifestSha256 ?? actualSha
            let versionDir: URL = root.appending(path: "versions/\(recordedSha)")
            try files.createDirectory(
                at: versionDir,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: Self.privateDirPermissions]
            )
            let binaryUrl: URL = versionDir.appending(path: "codex")
            try binaryData.write(to: binaryUrl)
            try files.setAttributes([.posixPermissions: Self.privateExecPermissions], ofItemAtPath: binaryUrl.path)
            let modelField: String = model.map { value in #","model":"\#(value)""# } ?? ""
            let manifest: String =
                #"{"active":{"version":"\#(version)","sha256":"\#(recordedSha)"}\#(modelField)}"#
            try Data(manifest.utf8).write(to: root.appending(path: "active.json"))
            return (actualSha, binaryUrl.path)
        }

        @Test("voice-managed-codex: ignores VOICE_CODEX and PATH when VOICE_CODEX_ROOT is missing")
        internal func ignoresPathAndLegacyEnvWhenManagedRootMissing() throws {
            CodexTrust.clearCaches()
            let root: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-no-fallback-")
            defer { try? FileManager.default.removeItem(at: root) }

            let fakeBinDir: URL = root.appending(path: "bin")
            try FileManager.default.createDirectory(at: fakeBinDir, withIntermediateDirectories: true)
            let pathCodex: URL = fakeBinDir.appending(path: "codex")
            try CodexTrustTests.TestMachO.fakeMachO(.current, tag: "PATH").write(to: pathCodex)
            try FileManager.default.setAttributes(
                [.posixPermissions: Self.privateExecPermissions], ofItemAtPath: pathCodex.path)

            let env: [String: String] = ["PATH": fakeBinDir.path, "VOICE_CODEX": pathCodex.path]
            let loginRes: Summaries.CodexCallResolution = Summaries.resolveCodexForLogin(environment: env)
            let callRes: Summaries.CodexCallResolution = Summaries.resolveCodexForCall(
                model: "gpt-6.1-sol", effort: "medium", environment: env)
            if case .missingCli = loginRes, case .missingCli = callRes {
                // Expected: missing VOICE_CODEX_ROOT never falls back to VOICE_CODEX or PATH.
            } else {
                Issue.record("expected .missingCli when VOICE_CODEX_ROOT unset, got login=\(loginRes) call=\(callRes)")
            }
        }

        @Test("voice-managed-codex: parses active.json with and without optional model and rejects malformed manifests")
        internal func validatesManagedManifestSchemaAndPaths() throws {
            CodexTrust.clearCaches()
            let root: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-manifest-")
            defer { try? FileManager.default.removeItem(at: root) }

            let sha: String = .init(repeating: "a", count: 64)
            let manifestPath: URL = root.appending(path: "active.json")
            try Data(#"{"active":{"version":"0.162.1","sha256":"\#(sha)"}}"#.utf8).write(to: manifestPath)
            let withoutModel: CodexTrust.ManagedManifest = try CodexTrust.readManagedManifest(in: root.path).get()
            #expect(withoutModel == .init(active: .init(version: "0.162.1", sha256: sha), model: nil))

            try Data(
                #"{"active":{"version":"0.163.0","sha256":"\#(sha)"},"model":"gpt-6.1-sol","extra":true}"#.utf8
            ).write(to: manifestPath)
            let withModel: CodexTrust.ManagedManifest = try CodexTrust.readManagedManifest(in: root.path).get()
            #expect(withModel == .init(active: .init(version: "0.163.0", sha256: sha), model: "gpt-6.1-sol"))

            let invalidManifests: [String] = [
                "",
                "{not json",
                #"{"active":{"version":"","sha256":"\#(sha)"}}"#,
                #"{"active":{"version":"0.162.1","sha256":"../../evil"}}"#,
                #"{"active":{"version":"0.162.1","sha256":"\#(String(repeating: "A", count: 64))"}}"#,
                #"{"active":{"version":"0.162.1","sha256":"short"}}"#,
                #"{"active":{"version":"0.162.1","sha256":"\#(sha)"},"model":123}"#,
            ]
            for bad in invalidManifests {
                try Data(bad.utf8).write(to: manifestPath)
                let result: Result<CodexTrust.ManagedManifest, CodexTrust.Rejection> = CodexTrust.readManagedManifest(
                    in: root.path)
                if case let .failure(rejection) = result {
                    #expect(rejection.code == .invalidManifest, "expected invalidManifest for \(bad)")
                } else {
                    Issue.record("expected rejection for malformed manifest: \(bad)")
                }
            }
        }

        @Test("voice-managed-codex: rejects digest mismatch and untrusted Apple signature")
        internal func rejectsDigestMismatchAndUntrustedSignature() throws {
            CodexTrust.clearCaches()
            let root: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-digest-")
            let staging: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-digest-stage-")
            defer {
                try? FileManager.default.removeItem(at: root)
                try? FileManager.default.removeItem(at: staging)
            }

            let good: Data = CodexTrustTests.TestMachO.fakeMachO(.current, tag: "GOOD")
            let wrongSha: String = .init(repeating: "b", count: 64)
            _ = try Self.writeManagedInstall(in: root, version: "1.0.0", binaryData: good, manifestSha256: wrongSha)
            let digestResult: Result<CodexTrust.StagedBinary, CodexTrust.Rejection> = CodexTrust.stageManagedBinary(
                root: root.path, stagingRoot: staging.path
            ) { _ in .init(isValid: true) }
            if case let .failure(rej) = digestResult {
                #expect(rej.code == .digestMismatch)
            } else {
                Issue.record("expected .digestMismatch for mismatched active.json sha256")
            }

            _ = try Self.writeManagedInstall(in: root, version: "1.0.0", binaryData: good)
            let sigResult: Result<CodexTrust.StagedBinary, CodexTrust.Rejection> = CodexTrust.stageManagedBinary(
                root: root.path, stagingRoot: staging.path)
            if case let .failure(rej) = sigResult {
                #expect(rej.code == .untrustedSignature)
            } else {
                Issue.record("expected real Apple signature check to reject fake Mach-O")
            }
        }

        @Test("voice-managed-codex: rejects symlinks and world-writable manifest or root")
        internal func rejectsSymlinksAndWorldWritablePaths() throws {
            CodexTrust.clearCaches()
            let root: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-perms-")
            let staging: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-perms-stage-")
            defer {
                try? FileManager.default.removeItem(at: root)
                try? FileManager.default.removeItem(at: staging)
            }

            let good: Data = CodexTrustTests.TestMachO.fakeMachO(.current, tag: "GOOD")
            let installed: (sha256: String, binaryPath: String) = try Self.writeManagedInstall(
                in: root, version: "1.0.0", binaryData: good)
            let outsideTarget: URL = staging.appending(path: "outside-codex")
            try good.write(to: outsideTarget)
            try FileManager.default.removeItem(atPath: installed.binaryPath)
            try FileManager.default.createSymbolicLink(
                atPath: installed.binaryPath, withDestinationPath: outsideTarget.path)
            let symlinkResult: Result<CodexTrust.StagedBinary, CodexTrust.Rejection> = CodexTrust.stageManagedBinary(
                root: root.path, stagingRoot: staging.path
            ) { _ in .init(isValid: true) }
            if case let .failure(rej) = symlinkResult {
                #expect(rej.code == .wrongFormat)
            } else {
                Issue.record("expected symlinked managed binary to be rejected")
            }

            let manifestLink: URL = root.appending(path: "active.json")
            let manifestTarget: URL = staging.appending(path: "other-active.json")
            try FileManager.default.moveItem(at: manifestLink, to: manifestTarget)
            try FileManager.default.createSymbolicLink(at: manifestLink, withDestinationURL: manifestTarget)
            if case let .failure(rej) = CodexTrust.readManagedManifest(in: root.path) {
                #expect(rej.code == .invalidManifest)
            } else {
                Issue.record("expected symlinked active.json to be rejected")
            }

            try FileManager.default.removeItem(at: manifestLink)
            try FileManager.default.copyItem(at: manifestTarget, to: manifestLink)
            try FileManager.default.setAttributes(
                [.posixPermissions: Self.worldWritableFilePermissions], ofItemAtPath: manifestLink.path)
            if case let .failure(rej) = CodexTrust.readManagedManifest(in: root.path) {
                #expect(rej.code == .worldWritable)
            } else {
                Issue.record("expected world-writable active.json to be rejected")
            }

            try FileManager.default.setAttributes(
                [.posixPermissions: Self.worldWritablePermissions], ofItemAtPath: root.path)
            if case let .failure(rej) = CodexTrust.readManagedManifest(in: root.path) {
                #expect(rej.code == .worldWritable)
            } else {
                Issue.record("expected world-writable root to be rejected")
            }
        }

        @Test("voice-managed-codex: switches active version without restart and fails closed when removed")
        internal func followsActiveJsonUpdatesAndRemoval() throws {
            CodexTrust.clearCaches()
            let root: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-upgrade-")
            let staging: URL = try CodexTrustTests.TestMachO.makeTempDir("quiet-managed-upgrade-stage-")
            defer {
                try? FileManager.default.removeItem(at: root)
                try? FileManager.default.removeItem(at: staging)
            }

            let firstInstall: (sha256: String, binaryPath: String) = try Self.writeManagedInstall(
                in: root, version: "0.162.1",
                binaryData: CodexTrustTests.TestMachO.fakeMachO(.current, tag: "VER1"), model: "gpt-6.1-sol")
            let first: CodexTrust.StagedBinary = try CodexTrust.stageManagedBinary(
                root: root.path, stagingRoot: staging.path
            ) { _ in .init(isValid: true) }.get()
            #expect(first.identity.sha256 == firstInstall.sha256 && first.stagedPath != firstInstall.binaryPath)

            let secondInstall: (sha256: String, binaryPath: String) = try Self.writeManagedInstall(
                in: root, version: "0.163.0",
                binaryData: CodexTrustTests.TestMachO.fakeMachO(.current, tag: "VER2"), model: "gpt-6.1-sol")
            let second: CodexTrust.StagedBinary = try CodexTrust.stageManagedBinary(
                root: root.path, stagingRoot: staging.path
            ) { _ in .init(isValid: true) }.get()
            #expect(second.identity.sha256 == secondInstall.sha256 && second.stagedPath != first.stagedPath)

            try FileManager.default.removeItem(at: root.appending(path: "active.json"))
            let removedRes: Summaries.CodexCallResolution = Summaries.resolveCodexForLogin(
                mode: .managed(root: root.path, stagingRoot: staging.path))
            if case .missingCli = removedRes {
                // Expected after removal.
            } else {
                Issue.record("expected .missingCli after removing active.json, got \(removedRes)")
            }
        }

        @Test("voice-managed-codex: verifies pinned signed Codex fixture through VOICE_CODEX_ROOT end to end")
        internal func verifiesPinnedSignedCodexFixtureEndToEnd() throws {
            guard let outcome: PinnedCodexOutcome = try PinnedCodexFixture.runOnce() else { return }
            guard case let .ready(loginPath) = outcome.loginRes, case let .ready(callPath) = outcome.callRes else {
                Issue.record(
                    "expected signed fixture to pass managed verification: login=\(outcome.loginRes) call=\(outcome.callRes)"
                )
                return
            }
            #expect(loginPath != outcome.managedBinaryPath && callPath == loginPath)
        }
    }
}
