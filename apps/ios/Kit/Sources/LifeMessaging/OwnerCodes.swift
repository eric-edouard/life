import Foundation
import LifeTransport
import LifeWire
import Observation

@preconcurrency @MainActor @Observable
public final class OwnerCodes {
    public struct Item: Identifiable {
        let row: MessageVault.Row
        let record: CodeSaves.Record?
        public var id: String { record?.id ?? row.id }
        public var saved: Bool { record != nil }
        public var date: Date { row.at }
        public var network: String { row.network }
        public var phrase: Bool { row.kind == .phraseCopy }
        public var sensitive: Bool { row.kind.isCopy || row.kind == .phraseReference || row.kind == .keyReference }
        public var title: String {
            switch row.kind {
            case .wifi: "Wi-Fi password"
            case .door: "Door code"
            case .gate: "Gate code"
            case .password: "Password"
            case .token: "API key"
            case .phraseCopy, .phraseReference: "Recovery phrase"
            case .keyCopy, .keyReference: "Private key"
            }
        }
    }

    public private(set) var items: [Item] = []
    public private(set) var enabled = false
    public private(set) var unlocked = false
    public private(set) var value: String?
    public private(set) var presenter: UUID?
    public private(set) var failedPresenter: UUID?
    public func leave(_ id: UUID) {
        if presenter == id { lock() }
    }

    public private(set) var showing: String?
    public private(set) var lastVerified: Date?
    public private(set) var source: MessageRef?
    public private(set) var chat: ChatRef?
    public private(set) var failure: String?
    public private(set) var busy = false
    public private(set) var recoveryCode: String?
    public private(set) var needsKey = false
    public private(set) var checkingDeletions = false
    public private(set) var pending = false
    public private(set) var hasRecoveryKey = false
    private var linked: [MessageVault.Row] = []

    public func canReplace(_ item: Item) -> Bool {
        item.saved && linked.contains { $0.id == item.row.id }
    }

    private let visit: VaultVisit
    private let directory: URL
    private let deviceKey: @Sendable (String) -> any VaultKey

    init(
        directory: URL = .applicationSupportDirectory, visit: VaultVisit = VaultVisit(),
        deviceKey: (@Sendable (String) -> any VaultKey)? = nil
    ) {
        self.directory = directory
        self.visit = visit
        self.deviceKey = deviceKey ?? { EnclaveVaultKey(scope: $0, visit: visit) }
    }
    private weak var messaging: MessagingStore?
    private var vault: MessageVault?
    private var pairing: PairedLife?
    private var api: (any LifeVaultAPI & LifeMessagingAPI)?
    private var expiry: Task<Void, Never>?
    private var generation = UUID()
    private var saved: [Item] = []
    private var root: URL { directory.appendingPathComponent("message-vault") }
    private var copies: URL { directory.appendingPathComponent("code-copies") }
    private var reason: String { "Show codes and passwords" }

    public func lock() {
        expiry?.cancel()
        visit.close()
        generation = UUID()
        unlocked = false
        hide()
        recoveryCode = nil
        needsKey = false
    }

    private func matches(_ file: URL, _ id: String) throws -> Bool {
        guard FileManager.default.fileExists(atPath: file.path) else { return false }
        return try Data(contentsOf: file) == Data(id.utf8)
    }

    private var refusal: URL { root.appendingPathComponent("refused") }
    private var refused = false

    public func revoke() {
        guard let vault, !refused else { return }
        lock()
        refused = true
        messaging?.bindCodes(capture: nil)
        items = []
        saved = []
        linked = []
        hasRecoveryKey = false
        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            try Data(vault.identifier("pairing").utf8).write(to: refusal, options: .atomic)
        } catch { failure = "Couldn’t record the pairing change." }
    }

    public func hide() {
        value = nil
        showing = nil
        presenter = nil
        source = nil
        chat = nil
        lastVerified = nil
    }

    @discardableResult
    public func pair(
        _ life: PairedLife?, messaging: MessagingStore, api: any LifeVaultAPI & LifeMessagingAPI, forget: Bool = false
    ) -> Task<
        Void, Never
    > {
        lock()
        messaging.bindCodes(capture: nil)
        self.messaging = messaging
        self.api = api
        hidden = []
        pairing = life
        let old = vault
        vault = nil
        enabled = false
        checkingDeletions = false
        pending = false
        saved = []
        linked = []
        hasRecoveryKey = false
        items = []
        failure = nil
        if let life, let client = life.target.clientID {
            do {
                vault = try MessageVault(
                    root: root, origin: life.target.origin.absoluteString, client: client, deviceKey: deviceKey)
            } catch { failure = "Couldn’t open the codes on this device." }
        }
        let next = vault
        refused = next != nil && FileManager.default.fileExists(atPath: refusal.path)
        let directory = root
        return Task {
            do {
                if let old, forget { try await old.disable() }
                guard pairing == life else { return }
                if next != nil || forget {
                    try MessageVault.sweep(root: directory, keeping: next) { try deviceKey($0).forget() }
                    if FileManager.default.fileExists(atPath: refusal.path) {
                        let stamp = try Data(contentsOf: refusal)
                        if next.map({ Data($0.identifier("pairing").utf8) }) != stamp {
                            try FileManager.default.removeItem(at: refusal)
                            refused = false
                        }
                    }
                }
                guard let next else { return }
                try await next.resume()
                let file = copies.appendingPathComponent("records")
                if !refused,
                    try matches(copies.appendingPathComponent("pairing"), next.identifier("pairing")),
                    FileManager.default.fileExists(atPath: file.path)
                {
                    let journal = try JSONDecoder().decode(VaultCopies.self, from: Data(contentsOf: file))
                    guard vault === next else { return }
                    saved = journal.saves.records.compactMap { record in
                        journal.labels[record.id].map { Item(row: $0, record: record) }
                    }
                    checkingDeletions = journal.cancelling != nil || !journal.saves.deleted.isEmpty
                    pending = journal.pending != nil
                }
                try await bind(next)
            } catch { failure = "Couldn’t open the codes on this device." }
        }
    }

    private func bind(_ active: MessageVault) async throws {
        let ticket = await active.ticket()
        let rows = try await active.rows()
        guard vault === active, pairing == messaging?.pairedLife() else { throw VaultFailure.stale }
        enabled = ticket != nil
        guard !refused else { return }
        linked = rows
        items =
            saved + rows.filter { row in !saved.contains { $0.row.id == row.id } }.map { Item(row: $0, record: nil) }
        guard let ticket else { messaging?.bindCodes(capture: nil); return }
        messaging?.bindCodes { [weak self] page in
            Task {
                guard let self, !self.refused, self.vault === active else { return }
                do {
                    try await active.capture(page, ticket: ticket)
                    try await self.bind(active)
                } catch VaultFailure.stale {} catch { self.failure = "Couldn’t update these codes." }
            }
        }
    }

    private var hidden = Set<String>()

    public func updateHidden(_ refs: Set<String>) async {
        guard let vault else { return }
        if await applyHide(refs.subtracting(hidden), to: vault), self.vault === vault { hidden = refs }
    }

    public func invalidate(_ refs: Set<String>) async {
        guard let vault else { return }
        _ = await applyHide(refs, to: vault)
    }

    private func applyHide(_ refs: Set<String>, to vault: MessageVault) async -> Bool {
        guard !refs.isEmpty else { return true }
        lock()
        messaging?.bindCodes(capture: nil)
        items = saved
        linked = []
        do {
            try await vault.invalidate(refs)
            try await bind(vault)
            return true
        } catch {
            failure = "Couldn’t update these codes."
            return false
        }
    }

    private func check(_ token: UUID) throws {
        try Task.checkCancellation()
        guard token == generation, pairing != nil, pairing == messaging?.pairedLife(), visit.context != nil
        else { throw VaultFailure.stale }
    }

    private func run(
        fresh: Bool, presenter: UUID? = nil,
        _ work: (MessageVault, any LifeVaultAPI & LifeMessagingAPI, PairingTarget, UUID) async throws -> Void
    ) async {
        guard !busy, let vault, let api, let target = pairing?.target else { return }
        busy = true
        defer { busy = false }
        let token = generation
        failure = nil
        failedPresenter = nil
        hide()
        self.presenter = presenter
        do {
            let start = fresh || visit.context == nil
            try await visit.authenticate(reason: reason, fresh: fresh)
            try check(token)
            if start {
                expiry?.cancel()
                expiry = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(30)) } catch { return }
                    self?.lock()
                }
            }
            if refused {
                _ = try await api.readCodeSaves(for: target)
                try check(token)
                if FileManager.default.fileExists(atPath: refusal.path) {
                    try FileManager.default.removeItem(at: refusal)
                }
                refused = false
                try await bind(vault)
                try check(token)
            }
            try await work(vault, api, target, token)
            try check(token)
            unlocked = true
        } catch {
            if generation == token {
                if case MCPError.unknownPhone = error { revoke() }
                lock()
                failedPresenter = presenter
                if case MCPError.failed("Encrypted saves are full") = error {
                    failure = "Encrypted saves are full. Cancel the pending save or delete a copy."
                } else {
                    failure =
                        pending
                        ? "Still waiting for your computer to confirm the save."
                        : "Couldn’t verify access. Check your device lock and connection."
                }
            }
        }
    }

    public func showRecoveryKey() async {
        await run(fresh: true) { _, _, _, token in
            guard hasRecoveryKey else { throw VaultFailure.stale }
            let local = copies.appendingPathComponent("records")
            let journal = try JSONDecoder().decode(VaultCopies.self, from: Data(contentsOf: local))
            let key = deviceKey("copies." + journal.saves.vault)
            let recovered = try journal.unlock(key, reason: reason)
            try check(token)
            recoveryCode = recovered.code
        }
    }

    public func remove(_ item: Item?) async {
        await run(fresh: true) { vault, api, target, token in
            let local = copies.appendingPathComponent("records")
            var journal = try JSONDecoder().decode(VaultCopies.self, from: Data(contentsOf: local))
            guard let id = item?.record?.id ?? journal.pending?.save?.id else { throw VaultFailure.stale }
            let key = deviceKey("copies." + journal.saves.vault)
            _ = try journal.unlock(key, reason: reason)
            try check(token)
            try journal.remove(id)
            try journal.write(to: local)
            checkingDeletions = true
            saved.removeAll { $0.id == id }
            pending = journal.pending != nil
            try await bind(vault)
            try await useCopies(
                nil, save: false, code: nil, acknowledged: false,
                vault: vault, api: api, target: target, token: token)
        }
    }

    public func enable() async {
        await run(fresh: true) { vault, _, _, _ in
            try await vault.enable(reason: reason)
            try await bind(vault)
        }
    }

    public func disable() async {
        guard let vault else { return }
        lock()
        messaging?.bindCodes(capture: nil)
        do {
            try await vault.disable()
            try await bind(vault)
        } catch { failure = "Couldn’t turn off automatic saving." }
    }

    public func show(
        _ item: Item, presenter: UUID? = nil, save: Bool = false, code: String? = nil, acknowledged: Bool = false
    ) async {
        guard !Task.isCancelled else { return }
        await run(fresh: item.sensitive, presenter: presenter) { vault, api, target, token in
            if save || item.saved {
                try await self.useCopies(
                    item, save: save, code: code, acknowledged: acknowledged,
                    vault: vault, api: api, target: target, token: token)
                return
            }
            let opened = try await vault.open(item.row, reason: reason) { ref in
                try await api.readMessagingChatPage(
                    nil, before: nil, after: nil, around: ref, limit: 1, includeHidden: false)
            }
            try check(token)
            showing = item.id
            value = opened.message.value
            if opened.offlineVerified == nil {
                source = opened.message.id
                chat = opened.message.chat
            }
            lastVerified = opened.offlineVerified
        }
    }

    public func cited(in text: String) -> [Item] {
        guard let vault, !items.isEmpty, text.contains("life:msg:") else { return [] }
        return Self.cited(in: text, items: items, identifier: vault.identifier)
    }

    static func cited(in text: String, items: [Item], identifier: (String) -> String) -> [Item] {
        let ids = Set(
            text.matches(of: /\]\(life:(msg:[^\s)]+)\)/).compactMap { match -> String? in
                guard let ref = String(match.1).removingPercentEncoding, MessageRef(ref) != nil else { return nil }
                return identifier(ref)
            })
        return items.filter { ids.contains($0.row.id) }
    }

    static func safeName(_ raw: String) -> String? {
        let name = raw.precomposedStringWithCanonicalMapping
        guard name.utf16.count <= 40, name.split(separator: " ").count <= 4,
            name.wholeMatch(of: /\p{L}+(?:[ '’-]\p{L}+)*/) != nil,
            name.lowercased().firstMatch(of: /password|passcode|pin|code|key|token|phrase|otp|wi-?fi|secret|seed/)
                == nil
        else { return nil }
        return name
    }

    public func context(_ item: Item) -> String? {
        guard let vault, let messaging else { return nil }
        return Self.context(item, rows: messaging.list.rows, hidden: hidden, identifier: vault.identifier)
    }

    static func context(_ item: Item, rows: [ChatRow], hidden: Set<String>, identifier: (String) -> String) -> String? {
        var result: String?
        for row in rows {
            let refs = [row.ref?.description].compactMap { $0 } + (row.merged ?? []).map { $0.ref.description }
            guard refs.contains(where: { identifier($0) == item.row.chat }) else { continue }
            guard !row.marks.hiddenInLife, !row.marks.archived, hidden.isDisjoint(with: refs),
                !hidden.contains(row.person ?? ""), let name = safeName(row.name),
                result == nil || result == name
            else { return nil }
            result = name
        }
        return result
    }

    public func matching(_ words: String) -> [Item] {
        Self.matching(words, items: items, context: context)
    }

    static func matching(_ words: String, items: [Item], context: (Item) -> String? = { _ in nil }) -> [Item] {
        let terms = words.split(whereSeparator: { $0.isWhitespace })
        guard !terms.isEmpty else { return [] }
        return items.filter { item in
            let label = item.title + " " + item.network + " " + (context(item) ?? "")
            return terms.allSatisfy { label.localizedCaseInsensitiveContains(String($0)) }
        }
    }

    public func unlock(code: String? = nil, acknowledged: Bool = false) async {
        await run(fresh: false) { vault, api, target, token in
            try await useCopies(
                nil, save: false, code: code, acknowledged: acknowledged,
                vault: vault, api: api, target: target, token: token)
            try await bind(vault)
        }
    }

    private func useCopies(
        _ item: Item?, save: Bool, code: String?, acknowledged: Bool,
        vault: MessageVault, api: any LifeVaultAPI & LifeMessagingAPI, target: PairingTarget, token: UUID
    ) async throws {
        let local = copies.appendingPathComponent("records")
        let manager = FileManager.default
        var journal =
            manager.fileExists(atPath: local.path)
            ? try JSONDecoder().decode(VaultCopies.self, from: Data(contentsOf: local)) : nil
        let host: CodeSaves?
        var offline = false
        do {
            host = try await api.readCodeSaves(for: target)
        } catch MCPError.offline, MCPError.unreachable {
            guard !save, code == nil else { throw VaultFailure.unavailable }
            host = nil
            offline = true
        }
        try check(token)
        let binding = copies.appendingPathComponent("pairing")
        let scope = vault.identifier("pairing")
        let known = try matches(binding, scope)
        if offline && !known { if item != nil { throw VaultFailure.stale }; return }
        if let local = journal, let host, local.saves.vault != host.vault {
            guard local.canAdopt(sameComputer: known) else { throw VaultFailure.stale }
            journal = nil
        }
        if journal == nil {
            if host != nil && code == nil { recoveryCode = nil; needsKey = true; return }
            if host == nil && !save { return }
            if host == nil && !acknowledged {
                recoveryCode = VaultRecovery().code
                return
            }
            guard let entered = host == nil ? recoveryCode : code else { throw VaultFailure.stale }
            let newKey = try VaultRecovery(code: entered)
            if let host {
                guard host.vault == newKey.identity else { throw VaultFailure.stale }
                for record in host.records { _ = try newKey.restore(record) }
            }
            let key = deviceKey("copies." + newKey.identity)
            journal = try VaultCopies.enroll(newKey, key: key, at: local, reason: reason, sameComputer: known)
        }
        guard var journal else { throw VaultFailure.stale }
        let key = deviceKey("copies." + journal.saves.vault)
        let recovery = try journal.unlock(key, reason: reason)
        try check(token)
        needsKey = false
        hasRecoveryKey = true
        let kept = copies.appendingPathComponent("acknowledged")
        if host == nil && !known && !acknowledged {
            recoveryCode = recovery.code
            return
        }
        if acknowledged || host != nil {
            try Data(recovery.identity.utf8).write(to: kept, options: .atomic)
            recoveryCode = nil
        }
        if !offline {
            guard try matches(kept, recovery.identity) else {
                recoveryCode = recovery.code
                return
            }
            try Data(scope.utf8).write(to: binding, options: .atomic)
            let read: @Sendable () async throws -> CodeSaves? = { [weak self] in
                guard let self else { throw VaultFailure.stale }
                try await self.check(token)
                return try await api.readCodeSaves(for: target)
            }
            let send: @Sendable (CodeSaves.Change) async throws -> Void = { [weak self] change in
                guard let self else { throw VaultFailure.stale }
                try await self.check(token)
                try await api.changeCodeSaves(change, for: target)
            }
            pending = journal.pending != nil
            do {
                try await journal.sync(at: local, using: recovery, initial: host, read: read, send: send)
                try check(token)
                checkingDeletions = false
                if let item, save {
                    guard let row = linked.first(where: { $0.id == item.row.id }) else { throw VaultFailure.stale }
                    let opened = try await vault.open(row, reason: reason, preserve: recovery) { ref in
                        try await api.readMessagingChatPage(
                            nil, before: nil, after: nil, around: ref, limit: 1, includeHidden: false)
                    }
                    try check(token)
                    guard let record = opened.prepared else { throw VaultFailure.stale }
                    if item.saved, try recovery.restore(record).message.kind != item.row.kind {
                        throw VaultFailure.stale
                    }
                    try journal.prepare(record, replacing: item.record?.id, using: recovery)
                    try journal.write(to: local)
                    pending = true
                    try await journal.sync(at: local, using: recovery, read: read, send: send)
                    guard journal.saves.records.contains(record) else { throw VaultFailure.stale }
                }
            } catch MCPError.failed("Encrypted saves are full") {
                failure = "Encrypted saves are full. Cancel the pending save or delete a copy."
            } catch {
                saved.removeAll { journal.saves.deleted.contains($0.id) }
                items.removeAll { journal.saves.deleted.contains($0.id) }
                throw error
            }
        }
        try check(token)
        pending = journal.pending != nil
        saved = try journal.saves.records.map { record in
            Item(row: vault.row(try recovery.restore(record).message, person: nil), record: record)
        }
        let labels = Dictionary(uniqueKeysWithValues: saved.map { ($0.id, $0.row) })
        if labels != journal.labels {
            journal.labels = labels
            try journal.write(to: local)
        }
        try await bind(vault)
        try check(token)
        if !save, let item, let record = item.record {
            guard saved.contains(where: { $0.record == record }) else { throw VaultFailure.stale }
            let opened = try recovery.restore(record)
            let original = opened.message
            var current = false
            if !offline {
                do {
                    let page = try await api.readMessagingChatPage(
                        nil, before: nil, after: nil, around: original.id, limit: 1, includeHidden: false)
                    if let match = page.messages.first(where: { $0.id == original.id }),
                        !hidden.contains(original.chat.description),
                        !hidden.contains(page.chat.personNotify?.person ?? "")
                    {
                        current = VaultMessage.read(match, in: page, explicit: true) == original
                    }
                } catch MCPError.offline, MCPError.unreachable {
                    offline = true
                } catch MCPError.alreadyRemoved {
                } catch MCPError.refused(let text) where text.hasPrefix("no chat Messaging lists holds ") {}
            }
            try Task.checkCancellation()
            try check(token)
            if current {
                source = original.id
                chat = original.chat
            }
            showing = item.id
            value = opened.message.value
            lastVerified = offline ? opened.verified : nil
        }
    }
}
