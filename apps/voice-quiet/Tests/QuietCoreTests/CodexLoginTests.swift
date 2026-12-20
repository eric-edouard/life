import Foundation
import Testing

@testable import QuietCore

@Test func voiceUsesOnlyTheChosenLoginAndRechecksTheHome() throws {
    let files = FileManager.default
    let root = files.temporaryDirectory.appending(path: UUID().uuidString)
    let home = root.appending(path: "codex")
    try files.createDirectory(at: home, withIntermediateDirectories: true)
    defer { try? files.removeItem(at: root) }
    #expect(try Summaries.selectedHome(in: root).path == root.appending(path: "voice-quiet/codex").path)
    let marker = root.appending(path: "codex-linked")
    try Data().write(to: marker)
    #expect(try Summaries.selectedHome(in: root).path == home.path)
    try Summaries.checkHome(home)
    let redirect = root.appending(path: "redirect")
    try files.createSymbolicLink(at: redirect, withDestinationURL: home)
    #expect(throws: CocoaError.self) { try Summaries.checkHome(redirect) }
    try files.createSymbolicLink(
        at: home.appending(path: "AGENTS.override.md"), withDestinationURL: root.appending(path: "missing"))
    #expect(throws: CocoaError.self) { try Summaries.checkHome(home) }
    try files.removeItem(at: home.appending(path: "AGENTS.override.md"))
    try Data().write(to: home.appending(path: "AGENTS.md"))
    #expect(throws: CocoaError.self) { try Summaries.checkHome(home) }
    try Data("invalid".utf8).write(to: marker)
    #expect(throws: CocoaError.self) { try Summaries.selectedHome(in: root) }
}
