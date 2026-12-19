import Foundation
import LifeAppWire
import Testing
@testable import LifeApp

internal struct HelperTests {
    @Test("helper-launch-failure")
    internal func launchFailureRemainsVisible() async {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let result: Helper.CommandResult = await Helper.run(
            executable: directory.appending(path: "missing"), [], environment: [:], input: nil, directory: directory)
        #expect(result.code == -1)
        #expect(result.out.isEmpty)
        #expect(!result.err.isEmpty)
        #expect(HelperRead.failure(code: result.code) == .start)
    }

    @Test("helper-crash-failure", arguments: ["exit 7", "kill -TERM $$"])
    internal func processFailureCannotBecomeSuccessfulStatus(_ stop: String) async {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let result: Helper.CommandResult = await Helper.run(
            executable: URL(filePath: "/bin/sh"), ["-c", "printf '{}'; printf 'failed' >&2; \(stop)"],
            environment: [:], input: nil, directory: directory)
        #expect(result.code != 0)
        #expect(result.out == "{}")
        #expect(result.err == "failed")
        #expect(HelperRead.failure(code: result.code) == .exited)
        let parsed: Result<[String: String], HelperReadFailure> = HelperRead.parse(
            [String: String].self, code: result.code, out: result.out)
        if case .failure(let failure) = parsed {
            #expect(failure == .exited)
        } else {
            Issue.record("Failed helper output became a successful status")
        }
    }

    @Test("helper-stdin-broken-pipe")
    internal func brokenPipeOnStdinDoesNotCrashAndCleansUpChild() async {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        // Exceed the 64 KB macOS pipe buffer so writing deterministically hits EPIPE once the child closes stdin.
        let largeInput: String = .init(repeating: "x", count: 256 * 1024)

        let immediateExit: Helper.CommandResult = await Helper.run(
            executable: URL(filePath: "/bin/sh"), ["-c", "exit 0"],
            environment: [:], input: largeInput, directory: directory)
        #expect(immediateExit.code == -1)
        #expect(!immediateExit.err.isEmpty)

        // A child that closes stdin and keeps running must be terminated instead of hanging until its sleep finishes.
        let started: ContinuousClock.Instant = .now
        let closedStdinSleep: Helper.CommandResult = await Helper.run(
            executable: URL(filePath: "/bin/sh"), ["-c", "exec <&-; sleep 60"],
            environment: [:], input: largeInput, directory: directory)
        let elapsed: Duration = .now - started
        #expect(closedStdinSleep.code == -1)
        #expect(!closedStdinSleep.err.isEmpty)
        #expect(elapsed < .seconds(10))
    }
}
