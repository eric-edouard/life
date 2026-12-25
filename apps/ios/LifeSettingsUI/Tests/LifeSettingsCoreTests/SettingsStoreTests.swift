import Foundation
import LifeSettingsCore
import LifeSettingsUI
import LifeWire
import Testing

/// Controlled in-memory transport for `SettingsStore` tests.
private actor MockSettingsTransport: SettingsTransport {
    struct SentCall: Equatable, Sendable {
        let changes: [SettingChangeRequest.Change]
        let confirmed: Bool
    }

    var values: [String: SettingValue]
    var readFailure: SettingsReadError?
    var nextRefusal: String?
    var sentCalls: [SentCall] = []
    var readCount = 0

    init(values: [String: SettingValue]) {
        self.values = values
    }

    func setReadFailure(_ error: SettingsReadError?) {
        readFailure = error
    }

    func setNextRefusal(_ refusal: String?) {
        nextRefusal = refusal
    }

    func readSettings() async -> Result<SettingsView, SettingsReadError> {
        readCount += 1
        if let readFailure { return .failure(readFailure) }
        do {
            return .success(try Self.buildView(values: values))
        } catch {
            return .failure(.failed("\(error)"))
        }
    }

    func changeSettings(_ changes: [SettingChangeRequest.Change], confirmed: Bool) async -> String? {
        sentCalls.append(SentCall(changes: changes, confirmed: confirmed))
        if let refusal = nextRefusal {
            nextRefusal = nil
            return refusal
        }
        for change in changes {
            values[change.key] = change.value
        }
        return nil
    }

    private static func buildView(values: [String: SettingValue]) throws -> SettingsView {
        func jsonValue(_ value: SettingValue) throws -> String {
            let data = try JSONEncoder().encode(value)
            return String(decoding: data, as: UTF8.self)
        }
        let openAtLogin = try jsonValue(values["openAtLogin"] ?? .bool(true))
        let agentService = try jsonValue(values["agentService"] ?? .bool(true))
        let sources = try jsonValue(values["sources"] ?? .list([.string("mail"), .string("notes"), .string("photos")]))

        let json = """
            {
              "sections": [
                { "id": "computer", "title": "Your computer" },
                { "id": "agents", "title": "Agents" },
                { "id": "memory", "title": "Memory" }
              ],
              "settings": [
                {
                  "key": "openAtLogin",
                  "label": "Open at login",
                  "section": "computer",
                  "control": { "kind": "switch" },
                  "default": true,
                  "value": \(openAtLogin),
                  "isChanged": false,
                  "rules": []
                },
                {
                  "key": "agentService",
                  "label": "Automatic work",
                  "section": "agents",
                  "control": { "kind": "switch" },
                  "default": true,
                  "value": \(agentService),
                  "isChanged": false,
                  "rules": ["disable"],
                  "info": {
                    "title": "Automatic work",
                    "what": "Runs agents.",
                    "effect": "Stops background agent runs.",
                    "default": "On"
                  }
                },
                {
                  "key": "sources",
                  "label": "Data sources",
                  "section": "memory",
                  "control": { "kind": "multi", "options": ["mail", "notes", "photos"] },
                  "default": ["mail", "notes", "photos"],
                  "value": \(sources),
                  "isChanged": false,
                  "rules": []
                }
              ]
            }
            """
        return try JSONDecoder().decode(SettingsView.self, from: Data(json.utf8))
    }
}

@MainActor
@Test func storeLoadsAndSurfacesLoadErrors() async {
    let transport = MockSettingsTransport(values: [:])
    await transport.setReadFailure(.unreachable("Helper offline"))
    let store = SettingsStore(transport: transport)

    await store.load()
    #expect(store.view == nil)
    #expect(store.loadError == "Helper offline")
    #expect(!store.isLoading)

    await transport.setReadFailure(nil)
    await store.load()
    #expect(store.view != nil)
    #expect(store.loadError == nil)
    #expect(store.view?.setting("openAtLogin")?.value == .bool(true))
}

@MainActor
@Test func storeCommitsWholeChangeAndRefreshes() async throws {
    let transport = MockSettingsTransport(values: [:])
    let store = SettingsStore(transport: transport)
    await store.load()
    let setting = try #require(store.view?.setting("openAtLogin"))

    let result = await store.commitWholeChange(setting, to: .bool(false), confirmed: false)
    #expect(result == .saved)
    #expect(store.view?.setting("openAtLogin")?.value == .bool(false))
    #expect(store.failures["openAtLogin"] == nil)

    let calls = await transport.sentCalls
    #expect(calls == [.init(changes: [.init(key: "openAtLogin", value: .bool(false))], confirmed: false)])
}

@MainActor
@Test func storeGatesConfirmedChangeUntilConfirmed() async throws {
    let transport = MockSettingsTransport(values: [:])
    let store = SettingsStore(transport: transport)
    await store.load()
    let setting = try #require(store.view?.setting("agentService"))

    store.requestChange(setting, to: .bool(false))
    let pending = try #require(store.pendingConfirmation)
    #expect(pending.confirmation.title == "Turn off Automatic work?")
    #expect(pending.confirmation.isDestructive)
    #expect(await transport.sentCalls.isEmpty)

    // Cancel clears without writing.
    store.cancelPending()
    #expect(store.pendingConfirmation == nil)
    #expect(await transport.sentCalls.isEmpty)

    // Request again and confirm.
    store.requestChange(setting, to: .bool(false))
    store.confirmPending()
    #expect(store.pendingConfirmation == nil)

    // Wait briefly for the confirmation Task to finish.
    for _ in 0..<50 {
        if store.view?.setting("agentService")?.value == .bool(false) { break }
        try await Task.sleep(for: .milliseconds(10))
    }
    #expect(store.view?.setting("agentService")?.value == .bool(false))
    let calls = await transport.sentCalls
    #expect(calls == [.init(changes: [.init(key: "agentService", value: .bool(false))], confirmed: true)])
}

@MainActor
@Test func storePartialChangeUsesFreshReadSoRapidTogglesDoNotClobber() async throws {
    let transport = MockSettingsTransport(values: [:])
    let store = SettingsStore(transport: transport)
    await store.load()
    let staleSetting = try #require(store.view?.setting("sources"))

    async let first = store.commitPartialChange(staleSetting, confirmed: false) { held in
        held.with(.string("mail"), isIn: false)
    }
    async let second = store.commitPartialChange(staleSetting, confirmed: false) { held in
        held.with(.string("notes"), isIn: false)
    }
    let results = await [first, second]
    #expect(results == [.saved, .saved])
    #expect(store.view?.setting("sources")?.value == .list([.string("photos")]))
}

@MainActor
@Test func storeSurfacesRefusalPerKey() async throws {
    let transport = MockSettingsTransport(values: [:])
    await transport.setNextRefusal("Needs confirmation.")
    let store = SettingsStore(transport: transport)
    await store.load()
    let setting = try #require(store.view?.setting("openAtLogin"))

    let result = await store.commitWholeChange(setting, to: .bool(false), confirmed: false)
    #expect(result == .refused("Needs confirmation."))
    #expect(store.failures["openAtLogin"] == "Needs confirmation.")
    #expect(store.view?.setting("openAtLogin")?.value == .bool(true))
}
