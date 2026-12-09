import Foundation
import LifeAppWire
import Testing

/// What the server's tests write (`apps/voice/fixtures/wire/life/`, `expectWire`), read with the app's own types: a
/// shape changed on one side fails the gate.
private let fixtures = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().deletingLastPathComponent().appending(path: "voice/fixtures/wire/life")

private func fixture(_ name: String) throws -> Data {
  try Data(contentsOf: fixtures.appending(path: "\(name).json"))
}

@Test("mac-status-integrations-decodes: every row of /status/integrations, each field the app reads")
func statusIntegrationsDecode() throws {
  let rows = try JSONDecoder.life().decode([Integration].self, from: fixture("status_integrations"))
  #expect(
    rows.map(\.id) == ["ai", "source:notes", "source:gmail", "network:telegram", "source:voice", "source:apple-health"])
  // Every group of the server's union: one the app doesn't know would empty the whole list.
  #expect(rows.map(\.group) == [.ai, .sources, .sources, .messaging, .voice, .phone])
  let ai = try #require(rows.first)
  #expect(ai.state == .working)
  #expect(ai.howFarBack?.picked == "2025-11-28")
  #expect(ai.howFarBack?.choices.map(\.label) == ["The last 3 months", "The last year", "Everything"])
  #expect(ai.howFarBack?.choices.map { $0.pick == true } == [false, true, false])
  #expect(ai.requirements.contains { $0.kind == "credits" && $0.done })
  // The range shown chosen: the one he tapped, else Life's pick.
  #expect(ai.howFarBack?.choice(for: "2014-05-02")?.label == "Everything")
  #expect(ai.howFarBack?.choice(for: nil)?.label == "The last year")
  #expect(ai.howFarBack?.choice(for: "1999-01-01")?.label == "The last year")
  let notes = rows[1]
  #expect(notes.isMissingFullDiskAccess)
  #expect(!notes.isOn)
  #expect(rows[2].isHiddenInSetup == true)
  let telegram = rows[3]
  #expect(telegram.network == "telegram")
  #expect(telegram.state == .waitingOnUser)
  #expect(telegram.needsSignIn == true)
  #expect(telegram.bridgeLinked == false)
  #expect(telegram.holds != nil && telegram.backfill != nil && telegram.why != nil)
  #expect(telegram.requirements.map(\.kind) == ["key", "sign_in"])
}

@Test("the helper's `life app` answer decodes, with the status reads' address and key")
func appAnswerDecodes() throws {
  let info = try JSONDecoder().decode(Info.self, from: fixture("life_app"))
  #expect(info.started)
  #expect(info.owner?.name.isEmpty == false)
  #expect(info.nightlyEveryMinutes > 0 && info.restartAfterSeconds > 0)
  #expect(!info.supervised.isEmpty)
  #expect(info.status.url.hasPrefix("http://127.0.0.1:"))
  #expect(info.status.key == "local-key")
}

@Test("the helper's `life computer` answer decodes")
func computerDecodes() throws {
  let computer = try JSONDecoder().decode(Computer.self, from: fixture("life_computer"))
  #expect(computer.capable)
  #expect(computer.line.hasSuffix(" free"))
  #expect(computer.localLanguages?.contains("English") == true)
}

@Test("a network sign-in step decodes as the step it is, with its fields")
func signInStepDecodes() throws {
  guard case .step(let step) = try SignInReply.parsed(fixture("network_sign_in_step")) else {
    Issue.record("not a step")
    return
  }
  #expect(step.type == .appKeys)
  #expect(step.fields?.map(\.name) == ["api_id", "api_hash"])
  #expect(step.opens?.host == "my.telegram.org")
  #expect(step.fallbackFlow == "phone")
}

@Test("a cookies sign-in step decodes its page, its fields and each field's sources")
func signInCookiesStepDecodes() throws {
  guard case .step(let step) = try SignInReply.parsed(fixture("network_sign_in_step_cookies")) else {
    Issue.record("not a step")
    return
  }
  #expect(step.type == .cookies)
  let cookies = try #require(step.cookies)
  #expect(cookies.url.host == "www.example.com")
  #expect(cookies.userAgent != nil)
  #expect(cookies.waitForUrlPattern != nil)
  #expect(cookies.extractJs != nil)
  let field = try #require(cookies.fields.first)
  #expect(field.id == "session")
  #expect(field.required)
  #expect(field.sources.map(\.type) == [.cookie, .special, .requestHeader])
  #expect(field.sources.first?.cookieDomain == "www.example.com")
  #expect(field.sources.last?.requestUrlRegex == "^https://www\\.example\\.com/api/")
}

@Test("a display-and-wait sign-in step decodes what it shows")
func signInDisplayStepDecodes() throws {
  guard case .step(let step) = try SignInReply.parsed(fixture("network_sign_in_step_display")) else {
    Issue.record("not a step")
    return
  }
  #expect(step.type == .displayAndWait)
  #expect(step.display?.type == .qr)
  #expect(step.display?.data?.hasPrefix("tg://login") == true)
  #expect(step.fallbackFlow == "phone")
}
