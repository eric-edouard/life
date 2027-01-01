import Foundation
import LifeAppWire
import LifeWire
import Testing

@testable import LifeAppCore

@MainActor @Suite struct DiagnosticsExportTests {
    @Test("Exported archive contains only allowlisted JSON and zero bytes of planted PII, secrets, or raw logs")
    func archiveContainsZeroPlantedSecretsOrLogs() async throws {
        let planted: [String] = [
            "zara.decoy.fixture@example.test",
            "+15550199999",
            "tok-decoy-99887766",
            "Bearer decoy-token-4455",
            "/Users/zara-decoy-home/Library/Logs",
            "gpg failed to sign commit raw stderr",
            "Zara Decoy Fixture",
        ]

        let tempRoot: URL = FileManager.default.temporaryDirectory.appending(
            path: "life-diag-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        // Plant a noisy raw supervisor log next to the output directory to verify zero .log files are ever bundled.
        let fakeLog: URL = tempRoot.appending(path: "life-helper.log")
        try planted.joined(separator: "\n").write(to: fakeLog, atomically: true, encoding: .utf8)

        let taintedIntegration: Integration = try fixtureIntegration(
            "source:notes",
            [
                "id": "source:notes",
                "name": "Notes for \(planted[6]) (\(planted[0]))",
                "why": "\(planted[5]) for \(planted[1]) at \(planted[4]) with \(planted[2])",
                "state": "broken",
            ]
        )
        let taintedIdIntegration: Integration = try fixtureIntegration(
            "source:notes",
            [
                "id": "bad id \(planted[3])",
                "name": "Unsafe",
                "state": "off",
            ]
        )
        let replay: Replay = try Replay()
        replay.integrations = [taintedIntegration, taintedIdIntegration]
        await replay.supervisor.refresh()
        await replay.supervisor.refreshIntegrations()
        replay.supervisor.report(.unreachable, for: .webAddress)
        defer { replay.supervisor.stop() }

        let progress: SetupProgress = .init { _ in (0, #""off""#, "") }
        progress.reached(.computer)
        progress.reached(.pair)
        let endRead = progress.start(.webAddressRead, at: .pair)
        endRead(.failed)
        progress.reached(.address)

        let summary: DiagnosticsExport.Summary = replay.supervisor.diagnosticsSummary(
            currentStep: .address,
            appVersion: "0.14.3-test",
            osVersion: "macOS 15.0"
        )
        let archiveURL: URL = try DiagnosticsExport.writeArchive(
            to: tempRoot,
            summary: summary,
            events: progress.recentEvents
                + [
                    DiagnosticsExport.EventRecord(
                        at: "2026-12-20T00:00:00Z",
                        step: "tainted \(planted[0])",
                        operation: planted[2],
                        outcome: planted[5],
                        seconds: 1
                    )
                ]
        )

        // Extract every entry of the generated zip and scan ALL bytes across the entire archive.
        let extractDir: URL = tempRoot.appending(path: "extracted")
        try FileManager.default.createDirectory(at: extractDir, withIntermediateDirectories: true)
        let unzip: Process = .init()
        unzip.executableURL = URL(filePath: "/usr/bin/ditto")
        unzip.arguments = ["-x", "-k", archiveURL.path, extractDir.path]
        try unzip.run()
        unzip.waitUntilExit()
        #expect(unzip.terminationStatus == 0)

        let entries: [String] = try FileManager.default.contentsOfDirectory(atPath: extractDir.path).sorted()
        #expect(entries == ["setup-events.json", "setup-summary.json"])

        let rawZipBytes: Data = try Data(contentsOf: archiveURL)
        for secret in planted {
            #expect(rawZipBytes.range(of: Data(secret.utf8)) == nil)
        }
        for entry in entries {
            let content: String = try String(contentsOf: extractDir.appending(path: entry), encoding: .utf8)
            for secret in planted {
                #expect(!content.contains(secret))
            }
        }

        // Verify allowlisted summary structure and local enum event timeline (recorded even when remote reporting is off).
        let decodedSummary: DiagnosticsExport.Summary = try JSONDecoder().decode(
            DiagnosticsExport.Summary.self,
            from: Data(contentsOf: extractDir.appending(path: "setup-summary.json"))
        )
        #expect(decodedSummary.platform == "macos")
        #expect(decodedSummary.currentStep == "address")
        #expect(decodedSummary.activeFailureIds.contains("webAddress"))
        #expect(decodedSummary.integrations.map(\.id) == ["source:notes"])
        #expect(decodedSummary.integrations.first?.state == "broken")

        let decodedEvents: [DiagnosticsExport.EventRecord] = try JSONDecoder().decode(
            [DiagnosticsExport.EventRecord].self,
            from: Data(contentsOf: extractDir.appending(path: "setup-events.json"))
        )
        #expect(decodedEvents.map(\.step) == ["computer", "pair", "pair", "address"])
        #expect(decodedEvents[2].operation == "web-address-read")
        #expect(decodedEvents[2].outcome == "failed")
    }

    @Test("DiagnosticsExport.export writes archive into the requested directory and returns failure on invalid target")
    func exportReturnsArchiveResultAndCapturesErrors() throws {
        let tempRoot: URL = FileManager.default.temporaryDirectory.appending(
            path: "life-diag-export-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let summary: DiagnosticsExport.Summary = DiagnosticsExport.makeSummary(
            started: true,
            phonePaired: true,
            loginItemNeedsApproval: false,
            failureIds: [],
            integrations: [],
            currentStep: .computer,
            appVersion: "1.0-test",
            osVersion: "macOS 15.0"
        )
        let ok: Result<URL, any Error> = DiagnosticsExport.export(to: tempRoot, summary: summary, events: [])
        switch ok {
        case .success(let url):
            #expect(url.deletingLastPathComponent().standardizedFileURL == tempRoot.standardizedFileURL)
            #expect(FileManager.default.fileExists(atPath: url.path))
        case .failure(let error):
            Issue.record("Unexpected export failure: \(error)")
        }

        // Passing a regular file as the destination directory forces writeArchive to fail and return .failure.
        let blockingFile: URL = tempRoot.appending(path: "not-a-directory")
        try Data("x".utf8).write(to: blockingFile)
        let failed: Result<URL, any Error> = DiagnosticsExport.export(
            to: blockingFile, summary: summary, events: [])
        if case .success(let url) = failed {
            Issue.record("Expected failure for non-directory target, got \(url)")
        }
    }

    @Test("Setup.wait returns true after completion and false when cancelled")
    func setupWaitHonorsCancellation() async {
        let finished: Bool = await Setup.wait(.zero)
        #expect(finished == true)

        let task: Task<Bool, Never> = Task { await Setup.wait(.seconds(60)) }
        task.cancel()
        let cancelledResult: Bool = await task.value
        #expect(cancelledResult == false)
    }

    @Test("SatellitePairKey.parseResult returns success for valid keys and typed errors for invalid input")
    func satellitePairKeyParseResult() throws {
        let payload: Data = Data(#"{"o":"https://main.example.com","c":"code-1","p":"pub-1","n":"Studio"}"#.utf8)
        let b64url: String = payload.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        let parsed: SatellitePairKey = try SatellitePairKey.parseResult("LIFE1-\(b64url)").get()
        #expect(parsed.host == "main.example.com")
        #expect(parsed.name == "Studio")

        #expect(SatellitePairKey.parseResult("not-a-key") == .failure(.invalidFormat))
        let badPayload: String = Data(#"{"o":"http://insecure.example.com","c":"","p":""}"#.utf8)
            .base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        #expect(SatellitePairKey.parseResult("LIFE1-\(badPayload)") == .failure(.invalidPayload))
    }
}
