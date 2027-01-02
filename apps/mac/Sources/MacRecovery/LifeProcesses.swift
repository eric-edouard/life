import Darwin
import Foundation
import LifeAppWire

/// What runs from the installed Life.app: its launchd jobs, its processes, and the installer replacing it.
public enum LifeProcesses {
    public static let embeddedClientRelativePath = "Contents/Helpers/Life.app"
    private static let jobPrefix = "com.ericedouard.life."
    private static let agents = FileManager.default.homeDirectoryForCurrentUser
        .appending(path: "Library/LaunchAgents", directoryHint: .isDirectory)

    /// The label of one of Life's jobs that runs something inside `app` (voice's). Its program comes after
    /// `/usr/bin/env`, so every argument counts. The bridges run from a copy elsewhere and stay.
    static func jobLabel(_ plist: [String: Any], app: URL = Files.app) -> String? {
        guard let label = plist["Label"] as? String, label.hasPrefix(jobPrefix),
            let arguments = plist["ProgramArguments"] as? [String],
            arguments.contains(where: { $0.contains(app.path + "/") })
        else { return nil }
        return label
    }

    /// Sparkle's `Autoupdate` is told the app's identifier, its progress app the app's path. Another app's don't count.
    static func isInstaller(executable: String, arguments: [String], app: URL = Files.app) -> Bool {
        guard arguments.count > 1 else { return false }
        switch URL(filePath: executable).lastPathComponent {
        case "Autoupdate": return arguments[1] == "app.life.mac"
        case "Updater": return URL(filePath: arguments[1]).path == app.path
        default: return false
        }
    }

    /// Runs from the app and could write its data. Sparkle's own programs never do.
    static func isFromApp(executable: String, app: URL = Files.app) -> Bool {
        executable.hasPrefix(app.path + "/") && !executable.contains("/Sparkle.framework/")
    }

    /// The embedded Mac Catalyst client inside Life.app (`AppLauncher.client`).
    static func isEmbeddedClient(executable: String, app: URL = Files.app) -> Bool {
        executable.hasPrefix(app.path + "/\(embeddedClientRelativePath)/")
    }

    /// The Node that Life lends to agents' tools (what an agent left running on it is no command of Life's), and the
    /// photo model's server, which outlives the helper that started it.
    static func isLentTool(executable: String, app: URL = Files.app) -> Bool {
        executable == app.path + "/Contents/Resources/t3/bin/node"
            || executable == app.path + "/Contents/Helpers/llama/llama-server"
    }

    /// `life events wait`, which an agent leaves running until the owner answers: it only reads, and whoever started it
    /// asks again.
    static func isEventWait(executable: String, arguments: [String], app: URL = Files.app) -> Bool {
        executable == app.path + "/Contents/Helpers/life" && arguments.dropFirst().prefix(2) == ["events", "wait"]
    }

    public static func path(_ pid: Int32) -> String? {
        var bytes = [UInt8](repeating: 0, count: 4096)
        let n = proc_pidpath(pid, &bytes, UInt32(bytes.count))
        return n > 0 ? String(decoding: bytes.prefix(Int(n)), as: UTF8.self) : nil
    }

    static func arguments(_ pid: Int32) -> [String] {
        var name = [CTL_KERN, KERN_PROCARGS2, pid]
        var size = 0
        guard sysctl(&name, 3, nil, &size, nil, 0) == 0, size > 4 else { return [] }
        var bytes = [UInt8](repeating: 0, count: size)
        guard sysctl(&name, 3, &bytes, &size, nil, 0) == 0, size > 4 else { return [] }
        let count = Int(bytes.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) })
        // The executable's path, padding, then each argument.
        var rest = bytes[4..<size].drop { $0 != 0 }.drop { $0 == 0 }
        var found: [String] = []
        while found.count < count, !rest.isEmpty {
            found.append(String(decoding: rest.prefix { $0 != 0 }, as: UTF8.self))
            rest = rest.drop { $0 != 0 }.dropFirst()
        }
        return found
    }

    /// Every readable process. A dead or unreadable one isn't Life's: Life runs as this user, from a file that exists.
    private static func readable() -> [(pid: Int32, executable: String)] {
        var ids = [Int32](repeating: 0, count: 65536)
        let count = proc_listallpids(&ids, Int32(ids.count * 4))
        return ids.prefix(Int(max(0, count))).compactMap { pid in
            guard pid > 0, let executable = path(pid) else { return nil }
            return (pid, executable)
        }
    }

    public static var isInstalling: Bool {
        readable().contains { process in
            ["Autoupdate", "Updater"].contains(URL(filePath: process.executable).lastPathComponent)
                && isInstaller(executable: process.executable, arguments: arguments(process.pid))
        }
    }

    /// What runs from Life.app beside the caller.
    public static func running() -> [Int32] {
        readable().filter { $0.pid != getpid() && isFromApp(executable: $0.executable) }.map(\.pid)
    }

    /// Ends a Life that no longer answers, first so it restarts nothing, then what it started.
    public static func end(_ life: Int32) {
        var ids = [Int32](repeating: 0, count: 4096)
        let count = proc_listchildpids(life, &ids, Int32(ids.count * 4))
        guard kill(life, SIGKILL) == 0 else { return }
        for child in ids.prefix(Int(max(0, count))) where child > 1 { kill(child, SIGTERM) }
    }

    static func launchctl(_ arguments: String...) -> Int32 {
        let process = Process()
        process.executableURL = URL(filePath: "/bin/launchctl")
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch {
            HelperRead.log(error)
            return -1
        }
        process.waitUntilExit()
        return process.terminationStatus
    }

    static func launchAgents(prefix: String) -> [URL] {
        do {
            return try FileManager.default.contentsOfDirectory(at: agents, includingPropertiesForKeys: nil)
                .filter { $0.lastPathComponent.hasPrefix(prefix) && $0.pathExtension == "plist" }
        } catch {
            HelperRead.log(error)
            return []
        }
    }

    /// Unloads Life's jobs that run from Life.app and keeps their plists: the next `voice start --refresh` loads them.
    /// Call it once Life's own helpers have stopped, or one could load a job again. True once every job is gone.
    public static func stopJobs() -> Bool {
        let labels = launchAgents(prefix: jobPrefix).compactMap { file -> String? in
            do {
                let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: file), format: nil)
                return (plist as? [String: Any]).flatMap { jobLabel($0) }
            } catch {
                HelperRead.log(error)
                return nil
            }
        }
        let domain = "gui/\(getuid())/"
        for label in labels { _ = launchctl("bootout", domain + label) }
        for _ in 0..<100 {
            if labels.allSatisfy({ launchctl("print", domain + $0) != 0 }) { return true }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return false
    }

    /// Every job of Life that launchd has loaded, those that run outside Life.app too.
    public static func loadedJobs() -> [String] {
        launchAgents(prefix: jobPrefix).map { $0.deletingPathExtension().lastPathComponent }
            .filter { launchctl("print", "gui/\(getuid())/" + $0) == 0 }
    }

    /// Stops the jobs so that no restart starts them, then whatever still runs from Life.app. True once nothing is left.
    public static func pause(_ jobs: [String]) -> Bool {
        let domain = "gui/\(getuid())/"
        for job in jobs {
            _ = launchctl("disable", domain + job)
            _ = launchctl("bootout", domain + job)
        }
        for _ in 0..<150 {
            if jobs.allSatisfy({ launchctl("print", domain + $0) != 0 }) { return clear() == nil }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return false
    }

    public static func resume(_ jobs: [String]) {
        let domain = "gui/\(getuid())"
        for job in jobs {
            _ = launchctl("enable", domain + "/" + job)
            _ = launchctl("bootstrap", domain, agents.appending(path: job + ".plist").path)
        }
    }

    /// Whether an update could still move Life's files or bring an older app back.
    public static func isUpdating() -> Bool {
        let isUnsettled = access(Transaction.file.path, F_OK) == 0 && Transaction.active?.phase.terminal != true
        return isUnsettled || isInstalling || !launchAgents(prefix: "app.life.mac.recovery.").isEmpty
    }

    /// Whether a program of this user has something under `folder` open, a terminal standing in it too. When `lsof` can't
    /// say, it counts as yes. Spotlight reading a file doesn't count, as it opens any file at any time, nor does a
    /// program's own file: Codex is installed in Life's folder, other apps run it, and nothing writes through that.
    public static func isInUse(_ folder: URL) -> Bool {
        guard let open = openFiles() else { return true }
        return isInUse(folder, lsof: open, by: getpid())
    }

    /// What agents started and left behind, such as 1Password's background program, stands in their temporary folder
    /// once Life has stopped. It is asked to end and never killed: `isInUse` still refuses what stays.
    public static func endAgentLeftovers(_ folder: URL) {
        let place = folder.appending(path: agentTemporary)
        for turn in 0..<25 {
            let left = openFiles().map { standing(in: place, lsof: $0, by: getpid()) } ?? []
            if left.isEmpty { return }
            if turn == 0 { for pid in left { kill(pid, SIGTERM) } }
            Thread.sleep(forTimeInterval: 0.2)
        }
    }

    /// `TMPDIR` of every agent (`t3-server.ts`).
    private static let agentTemporary = "state/agent-service/t3/tmp"

    /// The programs whose current folder is `folder` or under it.
    static func standing(in folder: URL, lsof: Data, by own: Int32) -> [Int32] {
        var process: Int32?
        var file = ""
        var found: [Int32] = []
        for line in lsof.split(separator: UInt8(ascii: "\n")) {
            let value = String(bytes: line.dropFirst(), encoding: .utf8) ?? ""
            switch line.first {
            case UInt8(ascii: "p"): process = Int32(value)
            case UInt8(ascii: "f"): file = value
            case UInt8(ascii: "n"):
                guard file == "cwd", let process, process > 1, process != own,
                    value == folder.path || value.hasPrefix(folder.path + "/")
                else { continue }
                found.append(process)
            default: continue
            }
        }
        return found
    }

    private static func openFiles() -> Data? {
        let process = Process()
        process.executableURL = URL(filePath: "/usr/sbin/lsof")
        process.arguments = ["-n", "-P", "-w", "-u", "\(getuid())", "-F", "pan"]
        let out = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch {
            HelperRead.log(error)
            return nil
        }
        let bytes = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return bytes
    }

    private static let spotlight =
        "/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/Metadata.framework/Versions/A/Support/mdworker_shared"

    /// `lsof -F pan`: a line `p<process>`, then for each file it has open `f<number>`, `a<access>` and `n<file>`.
    static func isInUse(
        _ folder: URL, lsof: Data, by own: Int32, path: (Int32) -> String? = path,
        isGone: (Int32) -> Bool = { kill($0, 0) != 0 && errno == ESRCH }
    ) -> Bool {
        var process: Int32?
        var file = ""
        var access = ""
        for line in lsof.split(separator: UInt8(ascii: "\n")) {
            let value = String(bytes: line.dropFirst(), encoding: .utf8) ?? ""
            switch line.first {
            case UInt8(ascii: "p"): process = Int32(value)
            case UInt8(ascii: "f"): (file, access) = (value, "")
            case UInt8(ascii: "a"): access = value
            case UInt8(ascii: "n"):
                guard value == folder.path || value.hasPrefix(folder.path + "/"), process != own else { continue }
                guard let process else { return true }
                let program = path(process)
                guard
                    isGone(process) || (access == "r" && program == spotlight) || (file == "txt" && program == value)
                else { return true }
            default: continue
            }
        }
        return process == nil
    }

    /// What of the old version would not end, by the reason the phone is told.
    public enum Leftover: String, Sendable {
        case job = "job_stuck"
        case command = "still_running"
    }

    /// Life's helpers have stopped: unloads its jobs, then waits for the rest. What still runs when it gives up could
    /// write in its own format once the new version has converted the data. The leftovers of `isLentTool` and every
    /// `isEventWait` are asked to end at once, as they outlast any wait. Anything else has 20 seconds to finish, then is
    /// asked too, never killed. An import, the nightly and a conversation were ruled out before Life stopped.
    public static func clear() -> Leftover? {
        guard stopJobs() else { return .job }
        for process in readable()
        where isLentTool(executable: process.executable) || isEmbeddedClient(executable: process.executable) {
            kill(process.pid, SIGTERM)
        }
        for turn in 0..<150 {
            let left = running()
            if left.isEmpty { return nil }
            for pid in left
            where turn == 100 || isEventWait(executable: path(pid) ?? "", arguments: arguments(pid)) {
                kill(pid, SIGTERM)
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return .command
    }

    /// Runs a command with optional stdin, killed after `timeout` seconds so a hung tool cannot hold Life's start.
    public static func run(
        _ executable: URL, arguments: [String], input: String?, timeout: TimeInterval = 30
    ) -> (code: Int32, out: Data) {
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        let out = Pipe()
        let stdin = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        process.standardInput = stdin
        do { try process.run() } catch {
            HelperRead.log(error)
            return (-1, Data())
        }
        let limit = DispatchWorkItem { kill(process.processIdentifier, SIGKILL) }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: limit)
        defer { limit.cancel() }
        _ = fcntl(stdin.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        do {
            if let input { try stdin.fileHandleForWriting.write(contentsOf: Data(input.utf8)) }
            try stdin.fileHandleForWriting.close()
        } catch { HelperRead.log(error) }
        let bytes = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, bytes)
    }
}
