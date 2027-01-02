import Foundation
import LifeAppWire
import LifeWire
import Testing
import Wire

/// What the server's tests write (`fixtures/wire/life/`, `expectWire`), read with the app's own types: a
/// shape changed on one side fails the gate.
private let fixtures = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().appending(path: "../fixtures/wire/life")

private func fixture(_ name: String) throws -> Data {
    try Data(contentsOf: fixtures.appending(path: "\(name).json"))
}

@Test("mac-status-integrations-decodes: every row of /status/integrations, each field the app reads")
func statusIntegrationsDecode() throws {
    let rows = try JSONDecoder.wire.decode([Integration].self, from: fixture("read_integrations"))
    #expect(
        rows.map(\.id) == ["ai", "source:notes", "source:gmail", "network:telegram", "pendant", "source:apple-health"])
    // Every group of the server's union uses the shared wire model.
    #expect(rows.map(\.group) == [.ai, .sources, .sources, .messaging, .voice, .sources])
    let ai = try #require(rows.first)
    #expect(ai.state == .working)
    #expect(ai.value?.ask.isEmpty == false)
    #expect(ai.howFarBack?.choices.allSatisfy { $0.hours >= 0 } == true)
    #expect(ai.howFarBack?.picked == "2025-11-28")
    #expect(ai.howFarBack?.choices.map(\.label) == ["The last 3 months", "The last year", "Everything"])
    #expect(ai.howFarBack?.choices.map { $0.pick == true } == [false, true, false])
    #expect(ai.requirements.contains { $0.kind == "credits" && $0.done == true })
    // The range shown chosen: the one he tapped, else Life's pick.
    #expect(ai.howFarBack?.choice(for: "2014-05-02")?.label == "Everything")
    #expect(ai.howFarBack?.choice(for: nil)?.label == "The last year")
    #expect(ai.howFarBack?.choice(for: "1999-01-01")?.label == "The last year")
    let notes = rows[1]
    #expect(notes.isMissingFullDiskAccess)
    #expect(!notes.isSwitchedOn)
    #expect(rows[2].isHiddenInSetup == true)
    let telegram = rows[3]
    #expect(telegram.network == "telegram")
    #expect(telegram.state == .waitingOnUser)
    #expect(telegram.needsSignIn == true)
    #expect(telegram.bridgeLinked == false)
    #expect(telegram.isHomeserverMissing == true)
    #expect(telegram.holds != nil && telegram.backfill != nil && telegram.why != nil)
    #expect(telegram.requirements.map(\.kind) == ["key", "sign_in"])
}

@Test("the sign-in waits past the homeserver's first install (900 s of uv steps at their limits)")
func signInOutlastsFirstInstall() {
    #expect(Status.signInTimeout >= 1_500)
}

@Test("the helper's `life app` answer decodes, with the status reads' address and key")
func appAnswerDecodes() throws {
    let info = try JSONDecoder().decode(Info.self, from: fixture("life_app"))
    #expect(info.started)
    #expect(info.owner?.name.isEmpty == false)
    #expect(info.nightlyEveryMinutes > 0 && info.restartAfterSeconds > 0)
    #expect(!info.gatewayCommand.isEmpty && !info.nightlyCommand.isEmpty)
    #expect(!info.supervised.isEmpty)
    #expect(info.status.url.hasPrefix("http://127.0.0.1:"))
    #expect(info.status.key == "local-key")
    #expect(info.updateChecks)
    #expect(info.openAtLogin)
    #expect(info.connectorAddress?.hasSuffix("/mcp") == true)
    // What setup draws before the helper's first answer is the server's catalog, word for word.
    #expect(info.setup.firstRunPages.first == "computer" && info.setup.firstRunPages.contains("pair"))
    #expect(!info.setup.firstRunPages.contains("address") && info.setup.outsidePages.contains("address"))
    #expect(info.aiOverview?.memory.provider == "Claude")
    #expect(info.aiOverview?.askLife.source == .unset)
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
    #expect(step.fields.map(\.name) == ["api_id", "api_hash"])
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
    #expect(step.display?.type == .qrCode)
    #expect(step.display?.data?.hasPrefix("tg://login") == true)
    #expect(step.fallbackFlow == "phone")
}

@Test("web-address-answers-decode: check, the pick's lines and status as the gateway gives them")
func webAddressAnswersDecode() throws {
    func check(_ json: String) throws -> WebAddressCheck {
        try JSONDecoder().decode(WebAddressCheck.self, from: Data(json.utf8))
    }
    func line(_ json: String) throws -> WebAddressPickLine {
        try JSONDecoder().decode(WebAddressPickLine.self, from: Data(json.utf8))
    }
    let decoder: JSONDecoder = .init()
    #expect(try decoder.decode([WebAddressCheck].self, from: fixture("web_address_check")) == [.free])
    #expect(
        try check(#"{"status":"taken","suggestions":["sam-notes","sam31"]}"#)
            == .taken(suggestions: ["sam-notes", "sam31"]))
    #expect(try check(#"{"status":"retired"}"#) == .retired)
    #expect(try check(#"{"status":"blocked","reason":"sign-in"}"#) == .blocked(.signIn))
    #expect(try check(#"{"status":"blocked","reason":"company"}"#) == .blocked(.company))
    #expect(try check(#"{"status":"malformed"}"#) == .malformed)
    #expect((try? check(#"{"error":"relay down"}"#)) == nil)
    #expect(
        try decoder.decode([WebAddressPickLine].self, from: fixture("web_address_pick"))
            == [
                .stage(.name), .stage(.certificate), .stage(.reachable),
                .done(address: "https://sam-notes.hostedbyme.app"),
            ])
    #expect(try decoder.decode([WebAddressPickLine].self, from: fixture("web_address_waiting")) == [.waiting])
    #expect(try line(#"{"refused":"someone took it"}"#) == .refused(why: "someone took it"))
    #expect(try line(#"{"error":"no network"}"#) == .error("no network"))
    let status: WebAddressStatus = try decoder.decode(WebAddressStatus.self, from: fixture("web_address_status"))
    #expect(status.address == nil)
    #expect(status.name == "sam-notes.hostedbyme.app")
}

@Test("web-address-later-no-certificate: an address is ready only with a valid unexpired certificate")
func webAddressReadyOnlyWithItsCertificate() throws {
    let now = try #require(Date(wire: "2027-01-02T12:00:00Z"))
    func status(
        _ expires: String,
        address: String = #""https://sam-notes.hostedbyme.app""#
    ) throws -> WebAddressStatus {
        try JSONDecoder().decode(
            WebAddressStatus.self,
            from: Data(
                #"{"address":\#(address),"expires":\#(expires),"name":null,"renewFailed":"acme timeout"}"#.utf8))
    }
    let absent = try status("null")
    #expect(absent.readyAddress(asOf: now) == nil && !absent.isExpired(asOf: now))
    let empty = try status(#""""#)
    #expect(empty.readyAddress(asOf: now) == nil && !empty.isExpired(asOf: now))
    let malformed = try status(#""not-a-date""#)
    #expect(malformed.readyAddress(asOf: now) == nil && !malformed.isExpired(asOf: now))
    let noAddress = try status(#""2027-01-01T00:00:00.000Z""#, address: "null")
    #expect(noAddress.readyAddress(asOf: now) == nil && !noAddress.isExpired(asOf: now))
    let expired = try status(#""2027-01-01T00:00:00.000Z""#)
    #expect(expired.readyAddress(asOf: now) == nil && expired.isExpired(asOf: now))
    let exactBoundary = try status(#""2027-01-02T12:00:00.000Z""#)
    #expect(exactBoundary.readyAddress(asOf: now) == nil && exactBoundary.isExpired(asOf: now))
    let validFractional = try status(#""2027-03-09T00:00:00.000Z""#)
    #expect(
        validFractional.readyAddress(asOf: now) == "https://sam-notes.hostedbyme.app"
            && !validFractional.isExpired(asOf: now))
    let validPlain = try status(#""2027-03-09T00:00:00Z""#)
    #expect(
        validPlain.readyAddress(asOf: now) == "https://sam-notes.hostedbyme.app"
            && !validPlain.isExpired(asOf: now))
}

@Test("web-address-name-typed: lowercase, spaces to hyphens, the rest dropped, 30 at most")
func webAddressNameTyped() {
    #expect(WebAddressName.typed("Sam Notes") == "sam-notes")
    #expect(WebAddressName.typed("sam_é!42") == "sam42")
    #expect(WebAddressName.typed(String(repeating: "a", count: 40)).count == 30)
}

@Test("mac-setup-answers-decode: backup check and folders, and iMessage automation's read and check")
func setupAnswersDecode() throws {
    #expect(try JSONDecoder().decode(BackupCheck.self, from: fixture("life_backup_check")).ready)
    let folders = try JSONDecoder().decode([CloudFolder].self, from: fixture("life_backup_folders"))
    #expect(folders.map(\.name) == ["iCloud Drive", "Google Drive", "OneDrive"])
    #expect(folders.allSatisfy { $0.free == "12.3 GB" && $0.id == $0.path })
    let read = try JSONDecoder().decode(AutomationRead.self, from: fixture("life_imessage_automation"))
    #expect(read.acts == ["reaction", "reply"] && !read.isStale && read.accessibility == "done")
    let asked = try JSONDecoder().decode(AutomationOutcome.self, from: fixture("life_imessage_automation_asked"))
    #expect(asked.automation == "asked" && asked.proof == nil)
    let checked = try JSONDecoder().decode(AutomationOutcome.self, from: fixture("life_imessage_automation_checked"))
    #expect(
        checked.proof == [
            AutomationAct(act: "reaction", why: nil), AutomationAct(act: "reply", why: "made-up refusal"),
        ])
}

@Test("mac-failure-visible-decode: command errors and malformed answers never become success")
func helperReadFailures() throws {
    for (code, out, expected) in [
        (Int32(-1), "{}", HelperReadFailure.start), (1, "{}", .exited), (0, "not json", .decode),
    ] {
        switch HelperRead.parse(Info.self, code: code, out: out) {
        case .failure(let failure): #expect(failure == expected)
        case .success: Issue.record("a failed read became successful")
        }
    }
    let info = try HelperRead.decode(Info.self, from: fixture("life_app"))
    #expect(
        info.setup.firstRunPages == [
            "computer", "permissions", "ai", "computer_screen", "sources", "messaging", "far", "backup", "pair",
            "unlock",
        ])
    #expect(info.setup.outsidePages.count == 14)
    #expect(info.setup.teachVoice?.notices["not_set_up"]?.button == "Set up voice")
    #expect(info.setup.moveStages?.leave.last == "Parking this computer")
    #expect(info.setup.moveStages?.arrive.last == "Finishing up on this computer")
    #expect(info.fullDiskAccess == true)
}

@Test("shared integrations retain the phone's sparse requirements and future enum values")
func sharedIntegrationCompatibility() throws {
    let data = Data(
        #"{"id":"future","group":"future","state":"future","name":"Future","icon":"voice","privacy":"Local","requirements":[{"kind":"device"}]}"#
            .utf8)
    let row = try JSONDecoder.wire.decode(Integration.self, from: data)
    #expect(row.group == .unknown && row.state == .unknown)
    #expect(row.value == nil && row.howFarBack == nil)
    #expect(row.requirements.first?.done == nil)
}

@Test("S6 computer handoffs decode every action kind and step list")
func computerHandoffsDecode() throws {
    let json = """
        {
          "version": "abcdef0123456789",
          "handoffs": [
            {
              "id": "setup:backup",
              "title": "Set up backup",
              "detail": "Choose a backup location",
              "action": { "kind": "setup-page", "page": "backup" },
              "requestedAt": "2026-12-18T14:00:00.000Z",
              "acknowledgedAt": null
            },
            {
              "id": "dec_access_1",
              "title": "Give Life photo access",
              "action": { "kind": "access", "check": "photos", "status": "missing" },
              "steps": [
                { "check": "photos", "status": "missing", "text": "Allow Life to see your photos" },
                { "check": "contacts", "status": "done", "text": "Allow Life to read your contacts" }
              ],
              "requestedAt": "2026-12-18T14:01:00.000Z",
              "acknowledgedAt": "2026-12-18T14:01:01.000Z"
            }
          ]
        }
        """
    let reply = try JSONDecoder().decode(ComputerHandoffsReply.self, from: Data(json.utf8))
    #expect(reply.version == "abcdef0123456789")
    #expect(reply.handoffs.count == 2)
    #expect(reply.handoffs[0].action == .setupPage(page: "backup"))
    #expect(reply.handoffs[0].acknowledgedAt == nil)
    #expect(reply.handoffs[1].action == .access(check: "photos", status: "missing"))
    #expect(reply.handoffs[1].steps?.map(\.status) == ["missing", "done"])
}

@Test func providersAskSendsOnlyTheFieldsItWasGiven() throws {
    let list =
        try JSONSerialization.jsonObject(
            with: Data(HelperRead.json(ProvidersAsk("list")).utf8)) as? [String: String]
    #expect(list == ["op": "list"])
    let finish =
        try JSONSerialization.jsonObject(
            with: Data(
                HelperRead.json(
                    ProvidersAsk("finish-sign-in", instanceId: "a", flowId: "f", callback: "http://x")
                ).utf8)) as? [String: String]
    #expect(finish == ["op": "finish-sign-in", "instanceId": "a", "flowId": "f", "callback": "http://x"])
    let backup =
        try JSONSerialization.jsonObject(
            with: Data(
                HelperRead.json(
                    ProvidersAsk("set-backup", instanceId: "claude", model: "claude-opus-5-5", confirmed: true)
                ).utf8)) as? [String: AnyHashable]
    #expect(
        backup == [
            "op": "set-backup",
            "instanceId": "claude",
            "model": "claude-opus-5-5",
            "confirmed": true,
        ])
    let clear =
        try JSONSerialization.jsonObject(
            with: Data(HelperRead.json(ProvidersAsk("clear-backup")).utf8)) as? [String: String]
    #expect(clear == ["op": "clear-backup"])
}

@Test func agentAccountDecodesUsageLimitAndBackupFields() throws {
    let json = """
        {
          "instanceId": "codex",
          "label": "Codex",
          "enabled": true,
          "ready": true,
          "signedIn": true,
          "account": "user@example.test",
          "limit": {"kind": "session", "windowDurationMins": 300, "resetsAt": "2026-12-22T01:30:00Z"},
          "backupModel": "gpt-6.3-astra",
          "backupModels": [{"id": "gpt-6.3-astra", "name": "GPT-6.3-Astra", "isDefault": true}],
          "canAddAccount": false,
          "canInstall": false,
          "canRemove": false,
          "canSignIn": false,
          "canSignOut": true,
          "canUpdate": false
        }
        """
    let account = try JSONDecoder().decode(AgentAccount.self, from: Data(json.utf8))
    #expect(account.limit == .init(kind: "session", resetsAt: "2026-12-22T01:30:00Z", windowDurationMins: 300))
    #expect(account.backupModel == "gpt-6.3-astra")
    #expect(account.backupModels == [.init(id: "gpt-6.3-astra", name: "GPT-6.3-Astra", isDefault: true)])
}

@Test("setup report status decodes the helper's on, off and paired answers and rejects invalid ones")
func setupReportStatusDecodes() throws {
    #expect(try JSONDecoder().decode(SetupReportStatus.self, from: Data(#""on""#.utf8)) == .on)
    #expect(try JSONDecoder().decode(SetupReportStatus.self, from: Data(#""off""#.utf8)) == .off)
    #expect(try JSONDecoder().decode(SetupReportStatus.self, from: Data(#""paired""#.utf8)) == .paired)
    #expect(HelperRead.parse(SetupReportStatus.self, code: 0, out: #""unknown""#) == .failure(.decode))
    #expect(HelperRead.parse(SetupReportStatus.self, code: 1, out: #""on""#) == .failure(.exited))
}

@Test("mac-status-settings-roundtrip: GET /status/settings JSON with ISO dates and POST 400 refusals decode cleanly")
func statusSettingsRoundTrip() throws {
    // Server fixture round-trip through HelperRead.decode (uses JSONDecoder.wire ISO 8601 date strategy).
    let view = try HelperRead.decode(SettingsView.self, from: fixture("read_settings"))
    #expect(!view.sections.isEmpty)
    #expect(!view.settings.isEmpty)
    #expect(view.aiOverview?.at != nil)

    // Realistic inline payload with fractional-second ISO 8601 timestamp and section/setting structure.
    let inlineJSON = """
        {
          "aiOverview": {
            "agents": { "configured": "Off", "effective": "Off" },
            "askLife": { "configured": "Off", "effective": "Off", "source": "unset" },
            "at": "2026-12-25T09:15:30.250Z",
            "memory": { "engine": "claude", "provider": "Claude", "status": "Ready" }
          },
          "sections": [
            { "id": "general", "title": "General", "order": 1 }
          ],
          "settings": [
            {
              "key": "general.language",
              "section": "general",
              "label": "Language",
              "control": { "kind": "pills" },
              "value": "en",
              "default": "en",
              "isChanged": false,
              "rules": [],
              "choices": [
                { "value": "en", "label": "English" },
                { "value": "fr", "label": "French" }
              ]
            }
          ]
        }
        """
    let decoded = try HelperRead.decode(SettingsView.self, from: Data(inlineJSON.utf8))
    #expect(decoded.sections.map(\.id) == ["general"])
    #expect(decoded.setting("general.language")?.value == .string("en"))
    #expect(decoded.aiOverview?.at != nil)

    // POST /status/settings 400 refusal body decodes to the exact server refusal string, with safe fallback.
    let refusal = Status.decodeSettingsError(
        from: Data(#"{"error":"Not done: confirm before removing the monthly spending cap."}"#.utf8))
    #expect(refusal == "Not done: confirm before removing the monthly spending cap.")
    #expect(Status.decodeSettingsError(from: Data("{}".utf8)) == Status.settingsSaveFallbackError)
    #expect(Status.decodeSettingsError(from: Data("not json".utf8)) == Status.settingsSaveFallbackError)
}

@Test("life app answer decodes optional showTeachVoice and showExportRecordings flags")
func appAnswerVoiceVisibilityFlagsDecode() throws {
    let raw = try fixture("life_app")
    let baseline = try JSONDecoder().decode(Info.self, from: raw)
    #expect(baseline.showTeachVoice == false && baseline.showExportRecordings == false)

    var obj = try #require(JSONSerialization.jsonObject(with: raw) as? [String: Any])
    obj.removeValue(forKey: "showTeachVoice")
    obj.removeValue(forKey: "showExportRecordings")
    let omitted = try JSONDecoder().decode(Info.self, from: JSONSerialization.data(withJSONObject: obj))
    #expect(omitted.showTeachVoice == nil && omitted.showExportRecordings == nil)

    obj["showTeachVoice"] = true
    obj["showExportRecordings"] = false
    let updated = try JSONDecoder().decode(Info.self, from: JSONSerialization.data(withJSONObject: obj))
    #expect(updated.showTeachVoice == true && updated.showExportRecordings == false)
}

@Test("The server reads the exact journal and refusal written by the Mac")
func conversionWire() throws {
    let file = fixtures.appending(path: "../../storage-conversion.json").standardized
    let records = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: NSDictionary])
    let id = "42bfdd56-e481-4a46-8546-eaeebcd3fd20"
    var journal = StorageConversionJournal(
        id: id, bytes: 69_000_000_000, name: "Life-12345678",
        uuid: "5F1C0E1A-0000-4000-8000-000000000002", step: .making, jobs: [])
    var failure = StorageConversionFailure(id: id, missingBytes: 32_000_000_000, why: .space, at: 1_800_000_000_000)
    failure.requiredBytes = 80_000_000_000
    func encoded(_ value: some Encodable) throws -> NSDictionary {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? NSDictionary)
    }
    let request = try JSONDecoder().decode(
        StorageConversionRequest.self, from: JSONSerialization.data(withJSONObject: try #require(records["request"])))
    #expect(request.id == id && request.hasVoice == true)
    #expect(request.at == 1_800_000_000_000 && request.swappedAt == 1_799_999_999_000)
    var original = StorageConversionOriginal(
        uuid: journal.uuid, name: "Life Before Encryption", inode: "123", bytes: 69_000_000_000,
        swappedAt: 1_799_999_999_000, boot: "before")
    original.device = 44
    original.opened = "after"
    #expect(try encoded(original) == records["original"])
    #expect(try encoded(StorageDeletion(id: id, freedBytes: 64_000_000_000)) == records["deleted"])
    #expect(try encoded(journal) == records["journal"])
    journal.isLeftover = true
    #expect(try encoded(journal) == records["leftover"])
    #expect(try encoded(failure) == records["failure"])
}
