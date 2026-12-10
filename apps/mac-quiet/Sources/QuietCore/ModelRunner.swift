import Foundation

extension Helper {
    // MARK: Model calls

    /// Runs one call and answers it on whichever socket is open then (the server keeps a call across a reconnect and
    /// takes even a late answer). The server sends no more calls than it wants run at once.
    func run(_ request: LLMRequest) {
        let started = Date.now
        running.insert(request.id)
        model(request) { [self] output in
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

    /// The selected CLI in a fresh temp folder, with no tools, personal settings, MCP servers or session, signed in with the
    /// owner's subscription token; killed at the call's timeout. Prompt, output and errors go through files, so no
    /// pipe can fill up. `done` runs on `queue`.
    func model(_ request: LLMRequest, then done: @escaping @Sendable (LLMOutput) -> Void) {
        let token = request.engine == .claude ? secrets.claudeToken : nil
        if request.engine == .claude, token == nil {
            done(.unrun(id: request.id, signedOut: true, why: "no claudeToken in secrets.json"))
            return
        }
        guard let binary = request.engine == .claude ? Summaries.claudeBinary() : Summaries.codexBinary() else {
            done(.unrun(id: request.id, signedOut: false, why: "\(request.engine.rawValue) CLI not found"))
            return
        }
        if request.engine == .codex, !Summaries.codexSignedIn {
            done(
                .unrun(id: request.id, signedOut: true, why: "sign in: Life → Settings → Voice"))
            return
        }
        let files = FileManager.default
        let folder = files.temporaryDirectory.appending(path: "voice-llm-\(UUID().uuidString)")
        let input = folder.appending(path: "prompt.txt")
        let output = folder.appending(path: "out.json")
        let errors = folder.appending(path: "err.txt")
        let schema = folder.appending(path: "schema.json")
        let final = folder.appending(path: "final.json")
        let process = Process()
        process.executableURL = URL(filePath: binary)
        process.currentDirectoryURL = folder
        process.arguments =
            request.engine == .codex
            ? request.codexArguments(schema: schema.path, output: final.path, directory: folder.path)
            : request.claudeArguments
        process.environment = CLI.environment(
            adding: request.engine == .claude
                ? ["CLAUDE_CODE_OAUTH_TOKEN": token ?? "", "CLAUDE_CODE_MAX_OUTPUT_TOKENS": String(request.maxTokens)]
                : ["CODEX_HOME": Summaries.codexHome.path])
        process.terminationHandler = { [self] _ in
            queue.async { [self] in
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
                do { try FileManager.default.removeItem(at: folder) } catch {
                    log("llm cleanup failed: \(error.localizedDescription)")
                }
                done(reply)
            }
        }
        do {
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
            try Data(request.prompt.utf8).write(to: input)
            try Data(request.schema.utf8).write(to: schema)
            for file in [output, errors] { try Data().write(to: file) }
            process.standardInput = try FileHandle(forReadingFrom: input)
            process.standardOutput = try FileHandle(forWritingTo: output)
            process.standardError = try FileHandle(forWritingTo: errors)
            try process.run()
        } catch {
            log("llm launch failed: \(error.localizedDescription)")
            do { try files.removeItem(at: folder) } catch CocoaError.fileNoSuchFile {
            } catch { log("llm cleanup failed: \(error.localizedDescription)") }
            done(.unrun(id: request.id, signedOut: false, why: "\(request.engine.rawValue) did not start"))
            return
        }
        queue.asyncAfter(deadline: .now() + request.timeout) { [self] in
            guard process.isRunning else { return }
            timedOut.insert(request.id)
            // One that ignores SIGTERM would run on for good.
            CLI.stop(process)
        }
    }
}
