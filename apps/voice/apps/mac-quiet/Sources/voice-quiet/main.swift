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
import CoreAudio
import Foundation
import IOKit.ps
import IOKit.pwr_mgt
import Network
import QuietCore

/// The server: Life.app's voice job passes it (`apps/server/src/host/voice.ts`); a helper run on its own needs it.
let server = ProcessInfo.processInfo.environment["VOICE_URL"] ?? ""
let outboxFile = FileManager.default.homeDirectoryForCurrentUser
    .appending(path: "Library/Application Support/Life/voice-quiet/outbox.json")

func log(_ message: String) {
    FileHandle.standardError.write(Data("\(Date.now.formatted(.iso8601)) \(message)\n".utf8))
}

try runOneShotCommand()

if server.isEmpty {
    log("not starting: VOICE_URL names no server (README, Install)")
    exit(1)
}
let secrets = loadSecrets()
let helper = Helper()
helper.start()
StayAwake.start()
let workspace = NSWorkspace.shared.notificationCenter
_ = workspace.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: nil) { _ in helper.sleep() }
_ = workspace.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: nil) { _ in helper.wake() }
log("reporting which processes capture audio to \(server) (protocol \(macProtocol))")
RunLoop.main.run()
