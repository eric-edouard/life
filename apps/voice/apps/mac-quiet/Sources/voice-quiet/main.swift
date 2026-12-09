// voice-quiet: reports to the voice server which processes have the microphone on, and when the Mac sleeps, so
// the server leaves the Pendant's audio of the owner's dictation out of transcription (apps/mac-quiet/README.md).
// It is a sensor and a runner: which apps count as dictation, and every other rule, is the server's.
//
// It watches Core Audio's per-process "capturing input" flag (macOS 14.2+) of every process using audio, and sends
// the set of those capturing whenever it changes. No microphone permission, nothing read from the apps. It keeps one
// WebSocket open to the server and sends each event on it. Events the server hasn't acked wait in a JSON file and go
// again, in order, on every new socket, before its hello. The token is the Mac's own (it opens only the socket), read
// from `secrets.json` (QuietCore/Secrets.swift). `--list` prints every process Core Audio knows, with its flag, to
// check the bundle ids.
//
// The server also sends model calls on the socket (`llm`): Codex or Claude Code on the selected subscription, killed
// at the call's timeout, with the raw output on the same socket. `--setup-codex` signs in the helper's dedicated
// ChatGPT login; `--setup-claude-token` stores in `secrets.json` the token `claude setup-token` prints.
//
// On power it holds off idle sleep, so summaries run while the owner is away from the Mac.
import AppKit
import Foundation
import IOKit.ps
import IOKit.pwr_mgt
import QuietCore

/// The server: Life.app's voice job passes it (`apps/server/src/host/voice.ts`); a helper run on its own needs it.
let server = ProcessInfo.processInfo.environment["VOICE_URL"] ?? ""
let outboxFile = FileManager.default.homeDirectoryForCurrentUser
    .appending(path: "Library/Application Support/Life/voice-quiet/outbox.json")

func log(_ message: String) {
    FileHandle.standardError.write(Data("\(Date.now.formatted(.iso8601)) \(message)\n".utf8))
}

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

// MARK: The helper

// MARK: Main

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
    guard let binary = Summaries.codexBinary() else {
        print("Codex CLI not found.")
        exit(1)
    }
    try Summaries.makeCodexHome()
    let login = Process()
    login.executableURL = URL(filePath: binary)
    login.arguments = Summaries.codexLogin
    login.environment = CLI.environment(adding: Summaries.codexLoginEnvironment)
    try login.run()
    login.waitUntilExit()
    exit(login.terminationStatus)
}

/// Holds off idle sleep while the Mac is on power, so model calls run while the owner is away. The screen still sleeps,
/// and closing the lid still sleeps the Mac (the helper then says "sleep"). On battery, macOS decides.
enum StayAwake {
    /// Touched only on the main run loop.
    nonisolated(unsafe) private static var assertion: IOPMAssertionID?

    static func start() {
        update()
        let source = IOPSNotificationCreateRunLoopSource({ _ in StayAwake.update() }, nil).takeRetainedValue()
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .defaultMode)
    }

    static func update() {
        let info = IOPSCopyPowerSourcesInfo().takeRetainedValue()
        let onPower = IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() as String? == kIOPMACPowerKey
        if onPower, assertion == nil {
            var id = IOPMAssertionID(0)
            let created = IOPMAssertionCreateWithName(
                kIOPMAssertionTypePreventUserIdleSystemSleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
                "voice: summaries run while the Mac is on power" as CFString, &id)
            if created == kIOReturnSuccess {
                assertion = id
                log("on power: idle sleep held off")
            }
        } else if !onPower, let id = assertion {
            IOPMAssertionRelease(id)
            assertion = nil
            log("on battery: idle sleep allowed")
        }
    }
}

if server.isEmpty {
    log("not starting: VOICE_URL names no server (README, Install)")
    exit(1)
}
let secrets = loadSecrets()
let helper = Helper(server: server, outboxFile: outboxFile, secrets: secrets, log: log)
helper.start()
StayAwake.start()
let workspace = NSWorkspace.shared.notificationCenter
_ = workspace.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: nil) { _ in helper.sleep() }
_ = workspace.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: nil) { _ in helper.wake() }
log("reporting which processes capture audio to \(server) (protocol \(macProtocol))")
RunLoop.main.run()
