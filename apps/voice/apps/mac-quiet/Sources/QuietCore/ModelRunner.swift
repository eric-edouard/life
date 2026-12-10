import Foundation

extension Helper {
    /// The selected CLI in a fresh temp folder, with no tools, personal settings, MCP servers or session, signed in with the
    /// owner's subscription token; killed at the call's timeout. Prompt, output and errors go through files, so no
    /// pipe can fill up. `done` runs on `queue`.
    func model(_ request: LLMRequest, then done: @escaping @Sendable (LLMOutput) -> Void) {
        let token = request.engine == .claude ? secrets.claudeToken : nil
        if request.engine == .claude, token == nil {
            return done(.unrun(id: request.id, signedOut: true, why: "no claudeToken in secrets.json"))
        }
        guard let binary = request.engine == .claude ? Summaries.claudeBinary() : Summaries.codexBinary() else {
            return done(.unrun(id: request.id, signedOut: false, why: "\(request.engine.rawValue) CLI not found"))
        }
        if request.engine == .codex, !Summaries.codexSignedIn {
            return done(
                .unrun(id: request.id, signedOut: true, why: "sign in: Life → Settings → Voice"))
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
                let read = { (file: URL) in String(decoding: (try? Data(contentsOf: file)) ?? Data(), as: UTF8.self) }
                let reply = LLMOutput.ran(
                    id: request.id, stdout: read(output), stderr: read(errors),
                    final: request.engine == .codex ? read(final) : nil, status: process.terminationStatus,
                    timedOut: timedOut.remove(request.id) != nil)
                try? FileManager.default.removeItem(at: folder)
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
            try? files.removeItem(at: folder)
            return done(.unrun(id: request.id, signedOut: false, why: "\(request.engine.rawValue) did not start"))
        }
        queue.asyncAfter(deadline: .now() + request.timeout) { [self] in
            guard process.isRunning else { return }
            timedOut.insert(request.id)
            // One that ignores SIGTERM would run on for good.
            CLI.stop(process)
        }
    }
}
