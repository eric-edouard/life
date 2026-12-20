import Foundation
import QuietCore

// MARK: Secrets

/// Read once at launch, then kept in memory. Refuses a file others can read.
func loadSecrets() -> Secrets {
    do {
        let secrets = try Secrets.load(from: Secrets.file)
        if secrets.macToken == nil {
            log("no Mac token in \(Secrets.file.path) (README, Install step 3); the socket can't open without it")
        }
        return secrets
    } catch {
        log("not starting: \(error)")
        exit(1)
    }
}

// MARK: One-shot commands

/// `--list`, `--setup-claude-token` and `--setup-codex`: each runs to its end and exits; any other run goes on.
func runOneShotCommand() throws {
    if CommandLine.arguments.contains("--list") {
        for process in Audio.processes() {
            print("\(Audio.isCapturing(process) ? "capturing" : "idle     ")  \(Audio.name(process) ?? "?")")
        }
        exit(0)
    }

    if CommandLine.arguments.contains("--setup-claude-token") {
        FileHandle.standardError.write(Data("Paste the token `claude setup-token` printed, then Return: ".utf8))
        guard let token = Summaries.claudeToken(readLine() ?? "") else {
            print("No token given; nothing stored.")
            exit(1)
        }
        var stored = loadSecrets()
        stored.claudeToken = token
        try stored.save(to: Secrets.file)
        print("Stored in \(Secrets.file.path). Restart the helper to use it.")
        exit(0)
    }

    if CommandLine.arguments.contains("--setup-codex") {
        let binary: String
        switch Summaries.resolveCodexForLogin() {
        case let .ready(path):
            binary = path
        case let .missingCli(why), let .untrustedCli(why), let .unsupportedCli(why), let .stageFailed(why):
            print(why)
            exit(1)
        }
        try Summaries.makeCodexHome()
        let login = Process()
        login.executableURL = URL(filePath: binary)
        login.arguments = Summaries.codexLogin
        login.environment = try CLI.environment(adding: Summaries.codexLoginEnvironment)
        try login.run()
        login.waitUntilExit()
        exit(login.terminationStatus)
    }
}
