import Foundation
import Synchronization

extension Helper {
    private struct ResolvedLaunch: Sendable {
        let binary: String
        let token: String?
    }

    private struct PreparedLaunch: Sendable {
        let binary: String
        let token: String?
        let folder: URL
    }

    private struct LaunchFailure: Error, Sendable {
        let signedOut: Bool
        let why: String
    }

    private struct CallSnapshot: Sendable {
        var process: Process?
        var finished: Bool = false
    }

    /// Per-call launch/process state, synchronized across `Helper.queue` and timeout/termination callbacks.
    private final class CallState: Sendable {
        private let state: Mutex<CallSnapshot> = .init(.init())

        func markFinished() {
            state.withLock { snapshot in
                snapshot.finished = true
                snapshot.process = nil
            }
        }

        func setProcess(_ process: Process) {
            state.withLock { snapshot in
                snapshot.process = process
            }
        }

        func activeProcess() -> (finished: Bool, process: Process?) {
            state.withLock { snapshot in
                (snapshot.finished, snapshot.process)
            }
        }
    }

    // MARK: Model calls

    /// Runs one call and answers it on whichever socket is open then (the server keeps a call across a reconnect and
    /// takes even a late answer). The server sends no more calls than it wants run at once.
    func run(_ request: LLMRequest) {
        let started = Date.now
        let lease: URL?
        do {
            lease =
                request.engine == .codex
                ? try CodexTrust.acquireVoiceLease(root: ProcessInfo.processInfo.environment["VOICE_CODEX_ROOT"]) : nil
        } catch {
            answer(
                .unrun(
                    id: request.id, signedOut: false, why: "Codex is unavailable. Check installation in Life settings.")
            )
            return
        }
        running.insert(request.id)
        model(
            request,
            signedIn: { Summaries.codexSignedIn },
            codexMode: .managed(),
            resolveCodex: { model, effort, mode in
                Summaries.resolveCodexForCall(model: model, effort: effort, mode: mode)
            },
            then: { [self] output in
                if let lease { CodexTrust.releaseVoiceLease(lease) }
                running.remove(request.id)
                let ms = Int(Date.now.timeIntervalSince(started) * 1000)
                switch output {
                case let .ran(id, _, _, _, status, timedOut):
                    log("llm \(id) \(ms) ms: \(timedOut ? "killed at its timeout" : "exit \(status)")")
                case let .unrun(id, _, why):
                    log("llm \(id): not run (\(why))")
                }
                answer(output)
            }
        )
    }

    /// On the open socket, or once one is: a send that fails keeps the output for the next socket.
    func answer(_ output: LLMOutput) {
        guard let socket, fence.isOpen else { unsent.append(output); return }
        let generation = fence.generation
        socket.send(.string(output.message)) { [self] error in
            guard let error else { return }
            queue.async { [self] in
                drop(socket, generation: generation, error.localizedDescription)
                answer(output)
            }
        }
    }

    private static func resolveLaunch(
        for request: LLMRequest,
        claudeToken: String?,
        signedIn: () -> Bool,
        codexMode: Summaries.CodexCallMode,
        resolveCodex: (String, String?, Summaries.CodexCallMode) -> Summaries.CodexCallResolution
    ) -> Result<ResolvedLaunch, LaunchFailure> {
        if request.engine == .claude {
            guard let token: String = claudeToken else {
                return .failure(LaunchFailure(signedOut: true, why: "no claudeToken in secrets.json"))
            }
            guard let claudeBin: String = Summaries.claudeBinary() else {
                return .failure(LaunchFailure(signedOut: false, why: "claude CLI not found"))
            }
            return .success(ResolvedLaunch(binary: claudeBin, token: token))
        }
        switch resolveCodex(request.model, request.effort, codexMode) {
        case let .ready(path):
            guard signedIn() else {
                let why: String = "Open Life → AI accounts and check your ChatGPT sign-in."
                return .failure(LaunchFailure(signedOut: true, why: why))
            }
            return .success(ResolvedLaunch(binary: path, token: nil))
        case let .missingCli(why), let .untrustedCli(why), let .unsupportedCli(why), let .stageFailed(why):
            return .failure(LaunchFailure(signedOut: false, why: why))
        }
    }

    private static func removeFolder(_ folder: URL, log: @Sendable (String) -> Void) {
        do { try FileManager.default.removeItem(at: folder) } catch CocoaError.fileNoSuchFile {
        } catch { log("llm cleanup failed: \(error.localizedDescription)") }
    }

    private static func prepareLaunch(
        for request: LLMRequest,
        claudeToken: String?,
        signedIn: () -> Bool,
        codexMode: Summaries.CodexCallMode,
        resolveCodex: (String, String?, Summaries.CodexCallMode) -> Summaries.CodexCallResolution,
        deadline: DispatchTime,
        log: @Sendable (String) -> Void
    ) -> Result<PreparedLaunch, LaunchFailure> {
        let launch: ResolvedLaunch
        switch resolveLaunch(
            for: request, claudeToken: claudeToken, signedIn: signedIn, codexMode: codexMode,
            resolveCodex: resolveCodex)
        {
        case let .success(resolved): launch = resolved
        case let .failure(failure): return .failure(failure)
        }
        if DispatchTime.now() >= deadline {
            return .failure(LaunchFailure(signedOut: false, why: "\(request.engine.rawValue) timed out before launch"))
        }
        let files = FileManager.default
        let folder = files.temporaryDirectory.appending(path: "voice-llm-\(UUID().uuidString)")
        do {
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
            if request.engine == .codex {
                try CodexCatalog.prepare(
                    binary: launch.binary, model: request.model, directory: folder, timeout: request.timeout)
            }
            return .success(PreparedLaunch(binary: launch.binary, token: launch.token, folder: folder))
        } catch {
            log("llm launch failed: \(error.localizedDescription)")
            removeFolder(folder, log: log)
            let why: String =
                (error as? CodexCatalog.Failure)?.localizedDescription ?? "\(request.engine.rawValue) did not start"
            return .failure(LaunchFailure(signedOut: false, why: why))
        }
    }

    /// The selected CLI in a fresh temp folder, with no tools, personal settings, MCP servers or session, signed in with the
    /// owner's subscription token; killed at the call's timeout. Prompt, output and errors go through files, so no
    /// pipe can fill up. Blocking launch resolution and catalog prep run off `queue`; `done` runs on `queue`.
    func model(
        _ request: LLMRequest,
        signedIn: @escaping @Sendable () -> Bool,
        codexMode: Summaries.CodexCallMode,
        resolveCodex: @escaping @Sendable (String, String?, Summaries.CodexCallMode) -> Summaries.CodexCallResolution,
        then done: @escaping @Sendable (LLMOutput) -> Void
    ) {
        queue.async { [self] in
            let claudeToken: String? = secrets.claudeToken
            let deadline: DispatchTime = .now() + request.timeout
            let state = CallState()
            queue.asyncAfter(deadline: deadline) { [self] in
                let (finished, process) = state.activeProcess()
                guard !finished else { return }
                timedOut.insert(request.id)
                if let process, process.isRunning {
                    // One that ignores SIGTERM would run on for good.
                    CLI.stop(process)
                }
            }
            launchQueue.async { [self] in
                let prepared: Result<PreparedLaunch, LaunchFailure> = Self.prepareLaunch(
                    for: request,
                    claudeToken: claudeToken,
                    signedIn: signedIn,
                    codexMode: codexMode,
                    resolveCodex: resolveCodex,
                    deadline: deadline,
                    log: log
                )
                queue.async { [self] in
                    if timedOut.remove(request.id) != nil || DispatchTime.now() >= deadline {
                        state.markFinished()
                        if case let .success(ready) = prepared { Self.removeFolder(ready.folder, log: log) }
                        done(
                            .unrun(
                                id: request.id, signedOut: false,
                                why: "\(request.engine.rawValue) timed out before launch"))
                        return
                    }
                    let ready: PreparedLaunch
                    switch prepared {
                    case let .success(value): ready = value
                    case let .failure(failure):
                        state.markFinished()
                        done(.unrun(id: request.id, signedOut: failure.signedOut, why: failure.why))
                        return
                    }
                    spawnPrepared(request, ready: ready, state: state, then: done)
                }
            }
        }
    }

    private func spawnPrepared(
        _ request: LLMRequest,
        ready: PreparedLaunch,
        state: CallState,
        then done: @escaping @Sendable (LLMOutput) -> Void
    ) {
        let folder = ready.folder
        let input = folder.appending(path: "prompt.txt")
        let output = folder.appending(path: "out.json")
        let errors = folder.appending(path: "err.txt")
        let schema = folder.appending(path: "schema.json")
        let final = folder.appending(path: "final.json")
        let process = Process()
        process.executableURL = URL(filePath: ready.binary)
        process.currentDirectoryURL = folder
        process.arguments =
            request.engine == .codex
            ? request.codexArguments(schema: schema.path, output: final.path, directory: folder.path)
            : request.claudeArguments
        do {
            process.environment = CLI.environment(
                adding: request.engine == .claude
                    ? [
                        "CLAUDE_CODE_OAUTH_TOKEN": ready.token ?? "",
                        "CLAUDE_CODE_MAX_OUTPUT_TOKENS": String(request.maxTokens),
                    ]
                    : try Summaries.codexLoginEnvironment)
        } catch {
            state.markFinished()
            Self.removeFolder(folder, log: log)
            done(.unrun(id: request.id, signedOut: false, why: "Life couldn’t verify the ChatGPT sign-in folder."))
            return
        }
        process.terminationHandler = { [self] _ in
            queue.async { [self] in
                state.markFinished()
                let read = { (file: URL) -> String in
                    do { return String(decoding: try Data(contentsOf: file), as: UTF8.self) } catch {
                        self.log("llm output unreadable: \(error.localizedDescription)")
                        return ""
                    }
                }
                let reply = LLMOutput.ran(
                    id: request.id, stdout: read(output), stderr: read(errors),
                    final: request.engine == .codex ? read(final) : nil, status: process.terminationStatus,
                    timedOut: timedOut.remove(request.id) != nil)
                Self.removeFolder(folder, log: log)
                done(reply)
            }
        }
        do {
            try Data(request.prompt.utf8).write(to: input)
            try Data(request.schema.utf8).write(to: schema)
            for file in [output, errors] { try Data().write(to: file) }
            process.standardInput = try FileHandle(forReadingFrom: input)
            process.standardOutput = try FileHandle(forWritingTo: output)
            process.standardError = try FileHandle(forWritingTo: errors)
            state.setProcess(process)
            try process.run()
        } catch {
            state.markFinished()
            log("llm launch failed: \(error.localizedDescription)")
            Self.removeFolder(folder, log: log)
            done(.unrun(id: request.id, signedOut: false, why: "\(request.engine.rawValue) did not start"))
        }
    }
}
