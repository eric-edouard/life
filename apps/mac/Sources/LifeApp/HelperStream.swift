import Darwin
import Foundation
import LifeAppWire
import os

/// Streams one child process in its own process group (`POSIX_SPAWN_SETPGROUP`), draining stderr concurrently with a
/// bounded cap so noisy children never deadlock on a full pipe and cancellation kills leader plus descendants.
internal enum HelperStream {
    internal typealias StreamResult = (code: Int32, err: String)

    private typealias Launch = (
        executable: URL, args: [String], environment: [String: String], directory: URL, input: String?
    )
    private typealias PipePair = (read: Int32, write: Int32)
    private typealias SpawnedProcess = (pid: pid_t, stdoutFD: Int32, stderrFD: Int32)
    private typealias GroupState = (pid: pid_t?, isCancelled: Bool, hasExited: Bool)

    private static let stderrCaptureLimit: Int = 65_536
    private static let readBufferSize: Int = 4096
    /// Exceeds the helper's inner child escalation window (250 ms in `core/proc.ts`) so `life` can SIGKILL detached
    /// grandchildren (e.g. `codex login`) before the app escalates to SIGKILL on `life` itself.
    private static let killGraceMilliseconds: Int = 1_500
    private static let logLineLimit: Int = 240
    private static let signalExitBase: Int32 = 128
    private static let exitSignalMask: Int32 = 0x7f
    private static let exitCodeShift: Int32 = 8
    private static let exitCodeMask: Int32 = 0xff

    internal static func run(
        executable: URL, _ args: [String], environment: [String: String], directory: URL,
        input: String? = nil,
        line: @escaping @MainActor (String) -> Void
    ) async -> StreamResult {
        do { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) } catch {
            HelperRead.log(error)
            return (-1, error.localizedDescription)
        }
        let launch: Launch = (executable, args, environment, directory, input)
        let lock: OSAllocatedUnfairLock<GroupState> = .init(initialState: (nil, false, false))
        return await withTaskCancellationHandler {
            await executeStream(launch, lock: lock, line: line)
        } onCancel: {
            cancelGroup(lock: lock)
        }
    }

    private static func executeStream(
        _ launch: Launch, lock: OSAllocatedUnfairLock<GroupState>, line: @MainActor (String) -> Void
    ) async -> StreamResult {
        if Task.isCancelled {
            cancelGroup(lock: lock)
            return (-1, "")
        }
        let spawned: SpawnedProcess
        do {
            spawned = try spawnProcess(launch)
        } catch {
            HelperRead.log(error)
            return (-1, error.localizedDescription)
        }
        let alreadyCancelled: Bool = lock.withLock { group in
            group.pid = spawned.pid
            return group.isCancelled
        }
        if alreadyCancelled || Task.isCancelled {
            cancelGroup(lock: lock)
        }
        async let stderrData: Data = offPool {
            readBounded(fd: spawned.stderrFD, limit: stderrCaptureLimit)
        }
        let stdoutHandle: FileHandle = .init(fileDescriptor: spawned.stdoutFD, closeOnDealloc: true)
        var readFailed: Bool = false
        do {
            for try await text in stdoutHandle.bytes.lines {
                await line(text)
            }
        } catch {
            readFailed = true
            let wasCancelled: Bool = lock.withLock { $0.isCancelled }
            if !wasCancelled { HelperRead.log(error) }
        }
        let code: Int32 = await offPool { waitProcess(pid: spawned.pid) }
        if lock.withLock({ $0.isCancelled }), spawned.pid > 1 {
            _ = kill(-spawned.pid, SIGKILL)
        }
        // Keep cancellation armed until stderr drains to EOF: a descendant holding stderr open after the leader exits
        // remains in process group `-spawned.pid`, so POSIX keeps the pgid reserved and cancel can still terminate it.
        let rawStderr: Data = await stderrData
        lock.withLock { $0.hasExited = true }
        let wasCancelled: Bool = lock.withLock { $0.isCancelled }
        let errText: String = String(bytes: rawStderr, encoding: .utf8) ?? ""
        if code != 0, !readFailed, !wasCancelled {
            logStderrFailure(code: code, errText: errText)
        }
        return (code, errText)
    }

    private static func cancelGroup(lock: OSAllocatedUnfairLock<GroupState>) {
        let targetPid: pid_t? = lock.withLock { group in
            group.isCancelled = true
            guard !group.hasExited else { return nil }
            return group.pid
        }
        guard let targetPid, targetPid > 1 else { return }
        _ = kill(-targetPid, SIGTERM)
        let grace: DispatchTime = .now() + .milliseconds(killGraceMilliseconds)
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: grace) {
            let stillRunning: Bool = lock.withLock { !$0.hasExited }
            if stillRunning {
                _ = kill(-targetPid, SIGKILL)
            }
        }
    }

    private static func logStderrFailure(code: Int32, errText: String) {
        let firstLine: String? =
            errText
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
            .map { String($0.prefix(logLineLimit)) }
        let userInfo: [String: Any] = firstLine.map { [NSLocalizedDescriptionKey: $0] } ?? [:]
        HelperRead.log(NSError(domain: "LifeHelper", code: Int(code), userInfo: userInfo.isEmpty ? nil : userInfo))
    }

    private static func makePipe() throws -> PipePair {
        var descriptors: [Int32] = [-1, -1]
        guard pipe(&descriptors) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        _ = fcntl(descriptors[0], F_SETFD, FD_CLOEXEC)
        _ = fcntl(descriptors[1], F_SETFD, FD_CLOEXEC)
        return (descriptors[0], descriptors[1])
    }

    private static func spawnProcess(_ launch: Launch) throws -> SpawnedProcess {
        let outPipe: PipePair = try makePipe()
        let errPipe: PipePair
        do {
            errPipe = try makePipe()
        } catch {
            close(outPipe.read)
            close(outPipe.write)
            throw error
        }
        let inPipe: PipePair?
        let stdinFD: Int32
        if launch.input != nil {
            do {
                let pair = try makePipe()
                // Suppress SIGPIPE on this pipe fd only so an early child exit surfaces EPIPE instead of killing the app.
                _ = fcntl(pair.write, F_SETNOSIGPIPE, 1)
                inPipe = pair
                stdinFD = pair.read
            } catch {
                close(outPipe.read)
                close(outPipe.write)
                close(errPipe.read)
                close(errPipe.write)
                throw error
            }
        } else {
            inPipe = nil
            let devNull: Int32 = open("/dev/null", O_RDONLY | O_CLOEXEC)
            guard devNull >= 0 else {
                close(outPipe.read)
                close(outPipe.write)
                close(errPipe.read)
                close(errPipe.write)
                throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
            }
            stdinFD = devNull
        }
        defer { close(stdinFD) }

        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_adddup2(&actions, stdinFD, STDIN_FILENO)
        posix_spawn_file_actions_adddup2(&actions, outPipe.write, STDOUT_FILENO)
        posix_spawn_file_actions_adddup2(&actions, errPipe.write, STDERR_FILENO)
        posix_spawn_file_actions_addchdir_np(&actions, launch.directory.path)

        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        var defaultSignals: sigset_t = .init()
        sigfillset(&defaultSignals)
        var emptyMask: sigset_t = .init()
        sigemptyset(&emptyMask)
        posix_spawnattr_setsigdefault(&attr, &defaultSignals)
        posix_spawnattr_setsigmask(&attr, &emptyMask)
        let flags: Int32 =
            POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_CLOEXEC_DEFAULT
        posix_spawnattr_setflags(&attr, Int16(flags))
        posix_spawnattr_setpgroup(&attr, 0)

        var cArgs: [UnsafeMutablePointer<CChar>?] = ([launch.executable.path] + launch.args).map { strdup($0) } + [nil]
        var cEnv: [UnsafeMutablePointer<CChar>?] = launch.environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer {
            for pointer in cArgs { free(pointer) }
            for pointer in cEnv { free(pointer) }
        }

        var childPid: pid_t = 0
        let spawnCode: Int32 = posix_spawn(&childPid, launch.executable.path, &actions, &attr, &cArgs, &cEnv)
        close(outPipe.write)
        close(errPipe.write)
        guard spawnCode == 0 else {
            if let inPipe { close(inPipe.write) }
            close(outPipe.read)
            close(errPipe.read)
            throw POSIXError(POSIXErrorCode(rawValue: spawnCode) ?? .ENOENT)
        }
        if let inPipe, let text = launch.input {
            let payload = Array(text.utf8)
            DispatchQueue.global(qos: .userInitiated).async {
                payload.withUnsafeBytes { raw in
                    guard let base = raw.baseAddress else { return }
                    var offset = 0
                    while offset < raw.count {
                        let written = write(inPipe.write, base.advanced(by: offset), raw.count - offset)
                        if written > 0 { offset += written } else if errno != EINTR { break }
                    }
                }
                close(inPipe.write)
            }
        }
        return (childPid, outPipe.read, errPipe.read)
    }

    private static func offPool<Output: Sendable>(_ work: @escaping @Sendable () -> Output) async -> Output {
        await withCheckedContinuation { continuation in
            // Blocking POSIX read/waitpid must stay off Swift's cooperative pool or concurrent streams starve async tasks.
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: work())
            }
        }
    }

    private static func readBounded(fd descriptor: Int32, limit: Int) -> Data {
        defer { close(descriptor) }
        var captured: Data = .init()
        var buffer: [UInt8] = .init(repeating: 0, count: readBufferSize)
        while true {
            let count: Int = buffer.withUnsafeMutableBytes { pointer in
                read(descriptor, pointer.baseAddress, pointer.count)
            }
            if count > 0 {
                let remaining: Int = limit - captured.count
                if remaining > 0 {
                    captured.append(contentsOf: buffer.prefix(min(count, remaining)))
                }
            } else if count == 0 {
                break
            } else if errno != EINTR {
                break
            }
        }
        return captured
    }

    private static func waitProcess(pid: pid_t) -> Int32 {
        var status: Int32 = 0
        while true {
            let waited: pid_t = waitpid(pid, &status, 0)
            if waited >= 0 { break }
            if errno != EINTR { return -1 }
        }
        let signal: Int32 = status & exitSignalMask
        if signal == 0 {
            return (status >> exitCodeShift) & exitCodeMask
        }
        return signalExitBase + signal
    }
}
