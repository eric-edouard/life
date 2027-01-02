import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery
import os

/// Life's helper: the compiled binary in the bundle (`Contents/Helpers/life`), run with its files (`LIFE_CODE_DIR`), the
/// owner's data and Life's state under Application Support (Life keeps its secrets there, `SECRETS`), and any secret an
/// older Life left in the Keychain. The app never reads Life's files itself: it asks the helper (`app`, `computer`,
/// `settings`, `init`, `engine`, `backup`, `pair`, `sign-in`, `voice`, `connect-google`), so their shape lives in one place.
enum Helper {
    internal typealias CommandResult = (code: Int32, out: String, err: String)

    static let support = FileManager.default.homeDirectoryForCurrentUser
        .appending(path: "Library/Application Support/Life")
    static let data = support.appending(path: "data")
    static let state = support.appending(path: "state")
    static let binary = Bundle.main.bundleURL.appending(path: "Contents/Helpers/life")
    static let resources = Bundle.main.bundleURL.appending(path: "Contents/Resources/life")

    /// A GUI app's PATH is bare, so the usual tool folders are added (claude, codex), after the bundled tools (git, gog,
    /// and uv in `Helpers`, which the homeserver setup runs), which come first.
    static var path: String {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let helpers = Bundle.main.bundleURL.appending(path: "Contents/Helpers")
        let extra = [
            helpers.appending(path: "tools/bin").path, helpers.path, "\(home)/.local/bin", "\(home)/.bun/bin",
            "/opt/homebrew/bin", "/usr/local/bin",
        ]
        return (extra + [ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin"]).joined(separator: ":")
    }

    /// The helper's environment: `path`, Life's folders, and the secrets an older Life left in the Keychain (Life writes
    /// its own as files now, `SECRETS` in `core/secret.ts`).
    static var environment: [String: String] {
        var env = ProcessInfo.processInfo.environment
        // Guard against inherited ephemeral TMPDIRs (e.g. launcher shells whose temp folder is later deleted):
        // compiled Bun helpers extract native addons (.node) into TMPDIR at runtime.
        let currentTmp = env["TMPDIR"] ?? ""
        var isDir: ObjCBool = false
        if currentTmp.isEmpty
            || !FileManager.default.fileExists(atPath: currentTmp, isDirectory: &isDir)
            || !isDir.boolValue
        {
            env["TMPDIR"] = FileManager.default.temporaryDirectory.path
        }
        env["PATH"] = path
        env["LIFE_CODE_DIR"] = resources.path
        env["LIFE_OWNER_DATA_DIR"] = data.path
        env["LIFE_STATE_DIR"] = state.path
        env["LIFE_EVENTKIT"] = Bundle.main.bundleURL.appending(path: "Contents/Helpers/life-eventkit").path
        env["GIT_TEMPLATE_DIR"] = ""  // the bundled git carries no templates (a signed app holds only code)
        env["LIFE_BRIDGES_DIR"] = Bundle.main.bundleURL.appending(path: "Contents/Helpers/bridges").path
        env["LIFE_EMBEDDED_T3_DIR"] = Bundle.main.bundleURL.appending(path: "Contents/Resources/t3").path
        env["LIFE_LLAMA_SERVER"] = Bundle.main.bundleURL.appending(path: "Contents/Helpers/llama/llama-server").path
        env.merge(Keychain.all()) { _, kept in kept }
        return env
    }

    /// Isolated environment for pre-init satellite commands on a parked Mac: omits primary state, owner data, and Keychain.
    static var satelliteEnvironment: [String: String] {
        var env = ProcessInfo.processInfo.environment
        env.removeValue(forKey: "LIFE_OWNER_DATA_DIR")
        env.removeValue(forKey: "LIFE_STATE_DIR")
        env["PATH"] = path
        env["LIFE_CODE_DIR"] = resources.path
        env["LIFE_EVENTKIT"] = Bundle.main.bundleURL.appending(path: "Contents/Helpers/life-eventkit").path
        env["LIFE_LLAMA_SERVER"] = Bundle.main.bundleURL.appending(path: "Contents/Helpers/llama/llama-server").path
        return env
    }

    /// Runs a pre-init `life satellite ...` command with isolated environment and optional stdin payload (never argv secrets).
    static func runSatellite(_ args: [String], input: String? = nil) async -> CommandResult {
        let satDir = support.appending(path: "satellite")
        return await run(executable: binary, args, environment: satelliteEnvironment, input: input, directory: satDir)
    }

    /// One that is safe to end halfway, ended after a minute: Life's loop on a helper Mac must never wait on it for good.
    static func runBoundedSatellite(_ args: [String]) async -> CommandResult {
        let ran = await runCancellable(
            executable: binary, args, environment: satelliteEnvironment, timeout: .seconds(60))
        logSatellite(args, code: ran.code)
        return ran
    }

    /// Which step failed and how, readable in the system log; never what it printed.
    static func logSatellite(_ args: [String], code: Int32) {
        guard code != 0 else { return }
        Logger(subsystem: "app.life", category: "helper").error(
            "\(args.prefix(2).joined(separator: " "), privacy: .public) failed: \(code, privacy: .public)")
    }

    static func satelliteStatus() async -> SatelliteStatus? {
        let res = await runBoundedSatellite(["satellite", "status"])
        guard case .success(let status) = HelperRead.parse(SatelliteStatus.self, code: res.code, out: res.out) else {
            return nil
        }
        return status
    }

    /// The environment a tool on this Mac runs in (`claude`, its installer): the usual folders on `PATH`, so it finds what
    /// the helper finds, and none of Life's secrets.
    static var toolEnvironment: [String: String] {
        ProcessInfo.processInfo.environment.merging(["PATH": path]) { _, p in p }
    }

    static func process(_ args: [String]) -> Process {
        let p = Process()
        p.executableURL = binary
        p.arguments = args
        p.environment = environment
        p.currentDirectoryURL = support
        return p
    }

    static func silentProcess(executable: URL, arguments: [String]) -> Process {
        let p = Process()
        p.executableURL = executable
        p.arguments = arguments
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        return p
    }

    /// Supervisor children append to the existing process log; one-shot reads keep their own pipes.
    static func supervisedProcess(_ args: [String]) -> Process {
        let p = process(args)
        p.standardOutput = log(args.joined(separator: " "))
        p.standardError = p.standardOutput
        return p
    }

    /// The helper's output: ~/Library/Logs/life-<name>.log, opened to append (`O_APPEND`), so the server's one
    /// rotation rule (`rotateProcessLogs`, host/process-logs.ts) can empty it while the helper writes.
    private static func log(_ name: String) -> FileHandle? {
        let path = FileManager.default.homeDirectoryForCurrentUser
            .appending(path: "Library/Logs/life-\(name.replacingOccurrences(of: " ", with: "-")).log").path
        let fd = open(path, O_WRONLY | O_APPEND | O_CREAT, 0o644)
        return fd < 0 ? nil : FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    static func run(
        executable: URL, _ args: [String], environment: [String: String], input: String? = nil
    ) async -> CommandResult {
        await run(executable: executable, args, environment: environment, input: input, directory: support)
    }

    /// One command to its end: its exit code, what it printed (JSON for the app's reads) and its errors apart. `input` goes
    /// to its stdin (a key, never an argument other processes could list). A command the app reads line by line as it runs
    /// is `stream`'s; the rest go through here.
    internal static func run(
        executable: URL, _ args: [String], environment: [String: String], input: String?,
        directory: URL
    ) async -> CommandResult {
        // Life's folder is the working directory, and a tool the setup runs needs it to exist.
        do { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) } catch {
            HelperRead.log(error); return (-1, "", error.localizedDescription)
        }
        let p = Process()
        p.executableURL = executable
        p.arguments = args
        p.environment = environment
        p.currentDirectoryURL = directory
        let out = Pipe()
        let err = Pipe()
        p.standardOutput = out
        p.standardError = err
        let stdin = Pipe()
        if input != nil { p.standardInput = stdin }
        // Never `waitUntilExit` after an `await`: it waits on the thread it resumed on, which may not be the one told of
        // the end, and then never returns.
        let (ended, end) = AsyncStream.makeStream(of: Never.self)
        p.terminationHandler = { _ in end.finish() }
        do { try p.run() } catch { HelperRead.log(error); return (-1, "", error.localizedDescription) }
        if let input {
            // Suppress SIGPIPE on this pipe fd only so an early child exit surfaces EPIPE instead of killing the app.
            _ = fcntl(stdin.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
            do {
                try stdin.fileHandleForWriting.write(contentsOf: Data(input.utf8))
                try stdin.fileHandleForWriting.close()
            } catch {
                do { try stdin.fileHandleForWriting.close() } catch { /* returning write error */  }
                do { try out.fileHandleForReading.close() } catch { /* returning write error */  }
                do { try err.fileHandleForReading.close() } catch { /* returning write error */  }
                if p.isRunning { p.terminate() }
                p.waitUntilExit()
                HelperRead.log(error)
                return (-1, "", error.localizedDescription)
            }
        }
        async let o = readToEnd(out.fileHandleForReading)
        async let e = readToEnd(err.fileHandleForReading)
        let (od, ed) = await (o, e)
        // In a task of its own: a cancelled caller must still wait, since a running command has no exit code to read.
        await Task { for await _ in ended {} }.value
        if p.terminationStatus != 0 {
            HelperRead.log(NSError(domain: "LifeHelper", code: Int(p.terminationStatus)))
        }
        return (p.terminationStatus, String(decoding: od, as: UTF8.self), String(decoding: ed, as: UTF8.self))
    }

    @concurrent private static func readToEnd(_ handle: FileHandle) async -> Data {
        handle.readDataToEndOfFile()
    }

    /// One helper command, with the helper's own binary, environment and stdin.
    static func run(_ args: [String], input: String? = nil) async -> CommandResult {
        await run(executable: binary, args, environment: environment, input: input)
    }

    private enum CancellableOutcome: Sendable {
        case finished(CommandResult)
        case timedOut
    }

    /// One helper command to its end, its process group ended when its task is cancelled: one that waits on his browser, or
    /// that may take only so long.
    @MainActor static func runCancellable(_ args: [String]) async -> CommandResult {
        await runCancellable(executable: binary, args, environment: environment)
    }

    @MainActor internal static func runCancellable(
        executable: URL, _ args: [String], environment: [String: String]
    ) async -> CommandResult {
        var lines: [String] = []
        let ran = await HelperStream.run(
            executable: executable, args, environment: environment, directory: support, line: { lines.append($0) })
        return (ran.code, lines.joined(separator: "\n"), ran.err)
    }

    /// One helper command with a bounded timeout; cancellation or timeout terminates its process group.
    static func runCancellable(_ args: [String], timeout: Duration) async -> CommandResult {
        await runCancellable(executable: binary, args, environment: environment, timeout: timeout)
    }

    /// One command with a bounded timeout; cancellation or timeout terminates its process group.
    internal static func runCancellable(
        executable: URL, _ args: [String], environment: [String: String], timeout: Duration
    ) async -> CommandResult {
        await withTaskGroup(of: CancellableOutcome?.self) { group in
            group.addTask {
                let result = await runCancellable(executable: executable, args, environment: environment)
                return .finished(result)
            }
            group.addTask {
                do { try await Task.sleep(for: timeout) } catch { return nil }
                return .timedOut
            }
            while let outcome = await group.next() {
                guard let outcome else { continue }
                group.cancelAll()
                switch outcome {
                case .finished(let result): return result
                case .timedOut: return (-1, "", "timed out")
                }
            }
            return (-1, "", "cancelled")
        }
    }

    /// One helper command, its stdout lines passed to `line` as it prints, to its exit code. A cancelled task ends the
    /// process group: a sign-in he leaves leaves no work or descendant behind.
    static func stream(
        _ args: [String], input: String? = nil, _ line: @escaping @MainActor (String) -> Void
    ) async -> Int32 {
        await HelperStream.run(
            executable: binary, args, environment: environment, directory: support, input: input, line: line
        ).code
    }

    static func launchRecoveryAgent(plist: URL, ready: () -> Bool) throws {
        let process = Process()
        process.executableURL = URL(filePath: "/bin/launchctl")
        process.arguments = ["bootstrap", "gui/\(getuid())", plist.path]
        try process.run()
        let pollInterval: TimeInterval = 0.2
        for _ in 0..<300 {
            if !process.isRunning && process.terminationStatus != 0 { break }
            if ready() { return }
            Thread.sleep(forTimeInterval: pollInterval)
        }
        if process.isRunning { process.terminate() }
        throw RecoveryError.watcher
    }

    /// The helper's typed answers; a failed command is never decoded as a successful empty answer.
    @MainActor static func info() async -> Result<Info, HelperReadFailure> {
        let started = Date.now
        let answer = await runCancellable(["app"], timeout: .seconds(30))
        let result = HelperRead.parse(Info.self, code: answer.code, out: answer.out)
        let outcome: String
        switch result {
        case .success: outcome = "ok"
        case .failure: outcome = answer.code == -1 && answer.err == "timed out" ? "timeout" : "error"
        }
        UsageReporter.shared.recordReadLatency(
            surface: "host_start", durationSeconds: Date.now.timeIntervalSince(started), outcome: outcome)
        return result
    }

    static func computer() async -> Result<Computer, HelperReadFailure> {
        let answer = await run(["computer"])
        return HelperRead.parse(Computer.self, code: answer.code, out: answer.out)
    }

    static func languageMode(languages: [String], capable: Bool) async -> Result<LanguageMode, HelperReadFailure> {
        do {
            let json = try HelperRead.json(languages)
            let answer = await run(["computer", "--languages", json, "--capable", String(capable)])
            return HelperRead.parse(LanguageMode.self, code: answer.code, out: answer.out)
        } catch { return .failure(.decode) }
    }
}
