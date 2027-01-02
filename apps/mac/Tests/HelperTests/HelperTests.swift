import Darwin
import Foundation
import LifeAppWire
import os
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

    @Test("helper-run-returns-every-time")
    internal func everyFinishedCommandReturns() async throws {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let workers: Int = 4
        let commands: Int = 60
        let returned: OSAllocatedUnfairLock<Int> = .init(initialState: 0)
        for _ in 0..<workers {
            // Unstructured: a lost one must fail the count below, never hold the test.
            Task {
                for number in 0..<commands {
                    // Output open to the last: it closes as the command ends, just when the wait for the end begins.
                    let ran: Helper.CommandResult = await Helper.run(
                        executable: URL(filePath: "/bin/sh"), ["-c", "sleep 0.0\(number % 5); echo {}"],
                        environment: [:], input: nil, directory: directory)
                    if ran.code == 0 { returned.withLock { $0 += 1 } }
                }
            }
        }
        let deadline: ContinuousClock.Instant = .now + .seconds(60)
        while returned.withLock({ $0 }) < workers * commands, .now < deadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(returned.withLock { $0 } == workers * commands)
    }

    @Test("helper-run-cancelled-still-reads-the-exit")
    internal func cancelledCallerWaitsForTheEnd() async {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let run: Task<Helper.CommandResult, Never> = Task {
            await Helper.run(
                executable: URL(filePath: "/bin/sh"), ["-c", "exec >&- 2>&-; sleep 1; exit 7"],
                environment: [:], input: nil, directory: directory)
        }
        run.cancel()
        #expect(await run.value.code == 7)
    }

    @Test("A helper that hangs is ended at its limit, and the next one runs")
    internal func hungHelperIsBounded() async {
        let shell: URL = .init(filePath: "/bin/sh")
        let started: ContinuousClock.Instant = .now
        let hung: Helper.CommandResult = await Helper.runCancellable(
            executable: shell, ["-c", "trap '' TERM; while :; do sleep 1; done"], environment: [:],
            timeout: .milliseconds(300))
        #expect(hung.code == -1)
        #expect(ContinuousClock.now - started < .seconds(15))
        let next: Helper.CommandResult = await Helper.runCancellable(
            executable: shell, ["-c", "echo ok"], environment: [:], timeout: .seconds(10))
        #expect(next.code == 0)
        #expect(next.out == "ok")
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
            executable: URL(filePath: "/bin/sh"), ["-c", "exec <&-; exec sleep 60"],
            environment: [:], input: largeInput, directory: directory)
        let elapsed: Duration = .now - started
        #expect(closedStdinSleep.code == -1)
        #expect(!closedStdinSleep.err.isEmpty)
        #expect(elapsed < .seconds(10))
    }

    @Test("helper-stream-large-stderr")
    internal func streamCapturesLargeStderrWithoutDeadlock() async {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let collected: OSAllocatedUnfairLock<[String]> = .init(initialState: [])
        let started: ContinuousClock.Instant = .now
        // Emit 256 KiB on stderr (4x macOS 64 KiB pipe buffer) interleaved with stdout lines.
        let script: String = """
            printf 'line-one\\n'
            dd if=/dev/zero bs=1024 count=256 2>/dev/null | tr '\\0' 'e' >&2
            printf 'line-two\\n'
            exit 3
            """
        let result: HelperStream.StreamResult = await HelperStream.run(
            executable: URL(filePath: "/bin/sh"), ["-c", script],
            environment: ["PATH": "/usr/bin:/bin"], directory: directory
        ) { line in
            collected.withLock { $0.append(line) }
        }
        let elapsed: Duration = .now - started
        let lines: [String] = collected.withLock { $0 }
        #expect(elapsed < .seconds(10))
        #expect(result.code == 3)
        #expect(lines == ["line-one", "line-two"])
        #expect(result.err.utf8.count == 64 * 1024)
    }

    @Test("helper-stream-early-cancel")
    internal func streamEarlyCancellationLeavesNoChild() async {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let marker: URL = directory.appending(path: "ran.txt")
        let task: Task<HelperStream.StreamResult, Never> = Task {
            await withTaskCancellationHandler {
                await HelperStream.run(
                    executable: URL(filePath: "/bin/sh"), ["-c", "touch '\(marker.path)'; sleep 60"],
                    environment: ["PATH": "/usr/bin:/bin"], directory: directory
                ) { _ in
                    // ignored
                }
            } onCancel: {
                // cancellation propagates into HelperStream.run
            }
        }
        task.cancel()
        let started: ContinuousClock.Instant = .now
        let result: HelperStream.StreamResult = await task.value
        let elapsed: Duration = .now - started
        #expect(elapsed < .seconds(5))
        #expect(result.code != 0)
    }

    @Test("helper-stream-cancel-descendant")
    internal func streamCancelKillsLeaderAndDescendantHoldingPipes() async {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let pidFile: URL = directory.appending(path: "pids.txt")
        let script: String = """
            trap '' TERM
            sleep 60 &
            child=$!
            printf '%s %s\\n' "$$" "$child" > '\(pidFile.path)'
            printf 'ready\\n'
            wait "$child"
            """
        let startedStream: (task: Task<HelperStream.StreamResult, Never>, isReady: Bool) = await startUntilReady(
            executable: URL(filePath: "/bin/sh"), ["-c", script], directory: directory, readyLine: "ready")
        #expect(startedStream.isReady)

        let cancelStart: ContinuousClock.Instant = .now
        startedStream.task.cancel()
        let result: HelperStream.StreamResult = await startedStream.task.value
        let elapsed: Duration = .now - cancelStart
        #expect(elapsed < .seconds(5))
        #expect(result.code != 0)

        let text: String = (try? String(contentsOf: pidFile, encoding: .utf8)) ?? ""
        let pids: [pid_t] = text.split(whereSeparator: \.isWhitespace).compactMap { pid_t($0) }
        #expect(pids.count == 2)
        for pid in pids {
            #expect(await isGone(pid))
        }
    }

    @Test("helper-stream-cancel-stderr-descendant-after-leader-exit")
    internal func streamCancelKillsStderrOnlyDescendantAfterLeaderExits() async {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let pidFile: URL = directory.appending(path: "stderr-child.txt")
        // Descendant closes stdout, inherits stderr alone, and outlives the leader so HelperStream blocks on stderr EOF.
        let script: String = """
            (exec >/dev/null; sleep 60) &
            child=$!
            printf '%s\\n' "$child" > '\(pidFile.path)'
            printf 'leader-done\\n'
            exit 0
            """
        let startedStream: (task: Task<HelperStream.StreamResult, Never>, isReady: Bool) = await startUntilReady(
            executable: URL(filePath: "/bin/sh"), ["-c", script], directory: directory, readyLine: "leader-done")
        #expect(startedStream.isReady)
        // Give the leader a moment to finish exiting so cancellation arrives while awaiting stderr EOF.
        try? await Task.sleep(for: .milliseconds(100))

        let cancelStart: ContinuousClock.Instant = .now
        startedStream.task.cancel()
        _ = await startedStream.task.value
        let elapsed: Duration = .now - cancelStart
        // Far under the descendant's 60 s sleep, with room for a busy hosted Mac, where 5 s failed 2 runs in 10.
        #expect(elapsed < .seconds(30), "took \(elapsed)")

        let text: String = (try? String(contentsOf: pidFile, encoding: .utf8)) ?? ""
        let childPid: pid_t? = pid_t(text.trimmingCharacters(in: .whitespacesAndNewlines))
        #expect(childPid != nil)
        if let childPid {
            #expect(await isGone(childPid))
        }
    }

    @Test("helper-stream-nested-detached-cancel")
    internal func streamCancelAllowsHelperToEscalateDetachedGrandchildBeforeKill() async {
        let directory: URL = .temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let pidFile: URL = directory.appending(path: "nested-pids.txt")
        // Simulates `life sign-in codex`: parent runs in HelperStream's pgroup, spawns a TERM-ignoring detached
        // grandchild in its own session, handles SIGTERM by escalating SIGKILL to the grandchild after 250 ms, then exits.
        let pythonScript: String = """
            import os, signal, subprocess, sys, time
            child = subprocess.Popen(
                ["/bin/sh", "-c", "trap '' TERM; sleep 60"],
                start_new_session=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            def on_term(_sig, _frame):
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                time.sleep(0.25)
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                child.wait()
                sys.exit(1)
            signal.signal(signal.SIGTERM, on_term)
            with open(sys.argv[1], "w") as handle:
                handle.write(f"{os.getpid()} {child.pid}\\n")
            print("ready", flush=True)
            time.sleep(60)
            """
        let startedStream: (task: Task<HelperStream.StreamResult, Never>, isReady: Bool) = await startUntilReady(
            executable: URL(filePath: "/usr/bin/python3"), ["-c", pythonScript, pidFile.path], directory: directory,
            readyLine: "ready")
        #expect(startedStream.isReady)

        let cancelStart: ContinuousClock.Instant = .now
        startedStream.task.cancel()
        let result: HelperStream.StreamResult = await startedStream.task.value
        let elapsed: Duration = .now - cancelStart
        #expect(elapsed < .seconds(5))
        #expect(result.code == 1)

        let text: String = (try? String(contentsOf: pidFile, encoding: .utf8)) ?? ""
        let pids: [pid_t] = text.split(whereSeparator: \.isWhitespace).compactMap { pid_t($0) }
        #expect(pids.count == 2)
        for pid in pids {
            #expect(await isGone(pid))
        }
    }

    /// A killed descendant is a zombie until launchd reaps it, and `kill(pid, 0)` still finds a zombie.
    private func isGone(_ pid: pid_t) async -> Bool {
        let deadline: ContinuousClock.Instant = .now + .seconds(5)
        while kill(pid, 0) == 0 {
            if ContinuousClock.now > deadline { return false }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return true
    }

    private func startUntilReady(
        executable: URL, _ args: [String], directory: URL, readyLine: String
    ) async -> (task: Task<HelperStream.StreamResult, Never>, isReady: Bool) {
        let gate: (stream: AsyncStream<Bool>, continuation: AsyncStream<Bool>.Continuation) = AsyncStream.makeStream()
        let task: Task<HelperStream.StreamResult, Never> = Task {
            let result: HelperStream.StreamResult = await HelperStream.run(
                executable: executable, args,
                environment: ["PATH": "/usr/bin:/bin"], directory: directory
            ) { line in
                if line == readyLine {
                    gate.continuation.yield(true)
                    gate.continuation.finish()
                }
            }
            gate.continuation.yield(false)
            gate.continuation.finish()
            return result
        }
        var iterator: AsyncStream<Bool>.AsyncIterator = gate.stream.makeAsyncIterator()
        let isReady: Bool = await iterator.next() ?? false
        return (task, isReady)
    }
}
