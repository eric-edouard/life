import Foundation
import Testing

@testable import QuietCore

internal struct CodexConsumerFixture: Sendable {
    internal let staged: CodexTrust.StagedBinary
    internal let rejected: CodexTrust.VerificationReport
    internal let passed: CodexTrust.VerificationReport
}

extension CodexTrustTests {
    @Suite(.serialized)
    internal struct CodexConsumerTests {
        private static func makeFixture(in root: URL) -> CodexConsumerFixture {
            let stagedPath: String = root.appending(path: "staged-codex").path
            let staged: CodexTrust.StagedBinary = .init(
                sourcePath: "/managed/versions/\(String(repeating: "c", count: 64))/codex",
                stagedPath: stagedPath,
                identity: .init(
                    path: stagedPath,
                    sha256: String(repeating: "c", count: 64),
                    dev: 1,
                    ino: 1,
                    size: 128,
                    mtimeSec: 1,
                    mtimeNsec: 0,
                    ctimeSec: 1,
                    ctimeNsec: 0
                )
            )
            let rejected: CodexTrust.VerificationReport = .init(
                isPassed: false,
                model: "gpt-6.3-astra",
                exposedTools: ["collaboration.spawn_agent"],
                executedTools: [],
                leakedSentinels: [],
                detail: "exposed tools: collaboration.spawn_agent"
            )
            let passed: CodexTrust.VerificationReport = .init(
                isPassed: true,
                model: "gpt-6.3-astra",
                exposedTools: [],
                executedTools: [],
                leakedSentinels: [],
                detail: "verified"
            )
            return CodexConsumerFixture(staged: staged, rejected: rejected, passed: passed)
        }

        @Test
        internal func summariesManagedResolutionUsesCodexTrustAndFailsClosed() throws {
            CodexTrust.clearCaches()
            let root: URL = FileManager().temporaryDirectory.appending(path: "quiet-consumer-\(UUID().uuidString)")
            try FileManager().createDirectory(at: root, withIntermediateDirectories: true)
            defer {
                do { try FileManager().removeItem(at: root) } catch { /* Best-effort cleanup. */  }
            }
            let fixture: CodexConsumerFixture = Self.makeFixture(in: root)
            let rejectedRes: Summaries.CodexCallResolution = Summaries.resolveCodexForCall(
                model: "gpt-6.3-astra",
                effort: "low",
                mode: .managed(root: root.path, stagingRoot: root.path),
                stageManaged: { _, _ in .success(fixture.staged) },
                verify: { _, _, _ in fixture.rejected }
            )
            #expect(
                rejectedRes
                    == .unsupportedCli(
                        "Codex CLI failed isolation verification for gpt-6.3-astra: exposed tools: collaboration.spawn_agent"
                    )
            )
            let readyRes: Summaries.CodexCallResolution = Summaries.resolveCodexForCall(
                model: "gpt-6.3-astra",
                effort: "low",
                mode: .managed(root: root.path, stagingRoot: root.path),
                stageManaged: { _, _ in .success(fixture.staged) },
                verify: { _, _, _ in fixture.passed }
            )
            #expect(readyRes == .ready(fixture.staged.stagedPath))
        }

        @Test
        internal func summariesManagedLoginReturnsStagedPathAndMapsRejections() throws {
            let root: URL = FileManager().temporaryDirectory.appending(path: "quiet-login-\(UUID().uuidString)")
            try FileManager().createDirectory(at: root, withIntermediateDirectories: true)
            defer {
                do { try FileManager().removeItem(at: root) } catch { /* Best-effort cleanup. */  }
            }
            let fixture: CodexConsumerFixture = Self.makeFixture(in: root)
            let readyRes: Summaries.CodexCallResolution = Summaries.resolveCodexForLogin(
                mode: .managed(root: root.path, stagingRoot: root.path)
            ) { _, _ in .success(fixture.staged) }
            #expect(readyRes == .ready(fixture.staged.stagedPath))
            #expect(readyRes != .ready(fixture.staged.sourcePath))
            let stageFailRes: Summaries.CodexCallResolution = Summaries.resolveCodexForLogin(
                mode: .managed(root: root.path, stagingRoot: root.path)
            ) { _, _ in
                .failure(.init(candidate: fixture.staged.sourcePath, code: .stageFailed, detail: "permission denied"))
            }
            #expect(stageFailRes == .stageFailed("Codex staging failed: permission denied"))
            let digestFailRes: Summaries.CodexCallResolution = Summaries.resolveCodexForLogin(
                mode: .managed(root: root.path, stagingRoot: root.path)
            ) { _, _ in
                .failure(
                    .init(candidate: fixture.staged.sourcePath, code: .digestMismatch, detail: "expected a, got b"))
            }
            if case let .untrustedCli(why) = digestFailRes {
                #expect(why.contains("SHA-256"))
            } else {
                Issue.record("expected .untrustedCli on digest mismatch, got \(digestFailRes)")
            }
            let untrustedRes: Summaries.CodexCallResolution = Summaries.resolveCodexForLogin(
                mode: .managed(root: root.path, stagingRoot: root.path)
            ) { _, _ in
                .failure(.init(candidate: fixture.staged.sourcePath, code: .untrustedSignature, detail: "bad team id"))
            }
            if case .untrustedCli = untrustedRes {
                // Expected: untrusted signature maps to .untrustedCli, not .missingCli.
            } else {
                Issue.record("expected .untrustedCli on signature failure, got \(untrustedRes)")
            }
        }

        @Test
        internal func helperModelRefusesLaunchWhenIsolationProbeRejects() async throws {
            let root: URL = FileManager().temporaryDirectory.appending(path: "quiet-launch-\(UUID().uuidString)")
            try FileManager().createDirectory(at: root, withIntermediateDirectories: true)
            defer {
                do { try FileManager().removeItem(at: root) } catch { /* Best-effort cleanup. */  }
            }
            let fixture: CodexConsumerFixture = Self.makeFixture(in: root)
            let helper: Helper = .init(
                server: "http://127.0.0.1:1",
                outboxFile: root.appending(path: "outbox.jsonl"),
                secrets: Secrets()
            ) { _ in /* silent test logger */ }
            let message: String =
                #"{"type":"llm","id":"req-reject-1","engine":"codex","effort":"low","model":"gpt-6.3-astra","system":"sys","prompt":"hi","maxTokens":64,"timeoutMs":5000,"schema":{"type":"object"}}"#
            let request: LLMRequest = try #require(LLMRequest(message: message))
            let output: LLMOutput = await withCheckedContinuation { continuation in
                helper.model(
                    request,
                    signedIn: { true },
                    codexMode: .managed(root: root.path, stagingRoot: root.path),
                    resolveCodex: { model, effort, mode in
                        Summaries.resolveCodexForCall(
                            model: model,
                            effort: effort,
                            mode: mode,
                            stageManaged: { _, _ in .success(fixture.staged) },
                            verify: { _, _, _ in fixture.rejected }
                        )
                    },
                    then: { out in continuation.resume(returning: out) }
                )
            }
            if case let .unrun(id, signedOut, why) = output {
                #expect(id == "req-reject-1" && !signedOut && why.contains("failed isolation verification"))
            } else {
                Issue.record("expected Helper.model to refuse launch on rejected isolation probe, got \(output)")
            }
        }

        @Test(
            "codex-zero-tools: reject missing, duplicate or malformed voice models before inference",
            arguments: [
                #"{"models":[{"slug":"other","base_instructions":""}]}"#,
                #"{"models":[{"slug":"selected","base_instructions":""},{"slug":"selected","base_instructions":""}]}"#,
                #"{"models":[{"slug":"selected","base_instructions":false}]}"#,
            ])
        internal func rejectedVoiceCatalog(catalog: String) async throws {
            let files: FileManager = .default
            let root: URL = files.temporaryDirectory.appending(path: UUID().uuidString)
            try files.createDirectory(at: root, withIntermediateDirectories: false)
            defer { do { try files.removeItem(at: root) } catch { Issue.record(error) } }
            let binary: URL = root.appending(path: "fake")
            let script: String = """
                #!/bin/sh
                if [ "$1" != debug ]; then touch "\(root.path)/attempt"; exit 1; fi
                printf '%s' "$CODEX_HOME" > "\(root.path)/home"
                echo '\(catalog)'
                """
            try Data(script.utf8).write(to: binary)
            try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: binary.path)
            let helper: Helper = .init(
                server: "http://127.0.0.1:1", outboxFile: root.appending(path: "outbox"), secrets: Secrets()
            ) { _ in /* silent test logger */ }
            let message: String =
                #"{"type":"llm","id":"test","engine":"codex","model":"selected","system":"sys","prompt":"hi","maxTokens":64,"timeoutMs":5000,"schema":{}}"#
            let request: LLMRequest = try #require(LLMRequest(message: message))
            let output: LLMOutput = await withCheckedContinuation { continuation in
                helper.model(
                    request, signedIn: { true }, codexMode: .managed(root: root.path),
                    resolveCodex: { _, _, _ in .ready(binary.path) },
                    then: { continuation.resume(returning: $0) })
            }
            guard case let .unrun(_, signedOut, why) = output else { Issue.record("Unexpected inference"); return }
            #expect(!signedOut && why.contains("Update Life"))
            #expect(!files.fileExists(atPath: root.appending(path: "attempt").path))
            let home: String = try .init(contentsOf: root.appending(path: "home"), encoding: .utf8)
            #expect(!files.fileExists(atPath: home))
        }

        @Test("voice-quiet-launch-offload: blocking launch resolution never stalls Helper.queue and respects timeout")
        internal func blockingLaunchDoesNotStallHelperQueueAndRespectsTimeout() async throws {
            let files: FileManager = .default
            let root: URL = files.temporaryDirectory.appending(path: "quiet-offload-\(UUID().uuidString)")
            try files.createDirectory(at: root, withIntermediateDirectories: true)
            defer { try? files.removeItem(at: root) }

            let spawnedMarker: URL = root.appending(path: "spawned")
            let binary: URL = root.appending(path: "fake-codex")
            let script: String = """
                #!/bin/sh
                if [ "$1" = debug ]; then
                  echo '{"models":[{"slug":"gpt-6.3-astra","base_instructions":""}]}'
                  exit 0
                fi
                touch "\(spawnedMarker.path)"
                exit 0
                """
            try Data(script.utf8).write(to: binary)
            try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: binary.path)

            let helper: Helper = .init(
                server: "http://127.0.0.1:1", outboxFile: root.appending(path: "outbox.json"), secrets: Secrets()
            ) { _ in /* silent test logger */ }
            let message: String =
                #"{"type":"llm","id":"req-offload-1","engine":"codex","model":"gpt-6.3-astra","system":"sys","prompt":"hi","maxTokens":64,"timeoutMs":100,"schema":{}}"#
            let request: LLMRequest = try #require(LLMRequest(message: message))

            let entered = DispatchSemaphore(value: 0)
            let release = DispatchSemaphore(value: 0)
            let output: LLMOutput = await withCheckedContinuation { continuation in
                helper.model(
                    request,
                    signedIn: { true },
                    codexMode: .managed(root: root.path),
                    resolveCodex: { _, _, _ in
                        entered.signal()
                        _ = release.wait(timeout: .now() + 5)
                        return .ready(binary.path)
                    },
                    then: { out in
                        dispatchPrecondition(condition: .onQueue(helper.queue))
                        continuation.resume(returning: out)
                    }
                )
                // Wait until background launchQueue is blocked in resolveCodex.
                #expect(entered.wait(timeout: .now() + 5) == .success)
                // Helper.queue must remain responsive while launch resolution is blocked.
                let queueResponsive: Bool = helper.queue.sync { true }
                #expect(queueResponsive)
                // Let the 100 ms request timeout fire on Helper.queue while launch resolution is still blocked.
                Thread.sleep(forTimeInterval: 0.15)
                release.signal()
            }
            if case let .unrun(id, signedOut, why) = output {
                #expect(id == "req-offload-1" && !signedOut && why.contains("timed out"))
            } else {
                Issue.record("expected .unrun timeout when launch resolution exceeds request timeout, got \(output)")
            }
            #expect(!files.fileExists(atPath: spawnedMarker.path))
        }
    }
}
