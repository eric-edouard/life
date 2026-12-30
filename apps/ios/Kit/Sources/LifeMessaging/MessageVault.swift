import CryptoKit
import Foundation
import LifeWire

actor MessageVault {
    struct Row: Codable, Equatable, Sendable {
        let id: String
        let kind: VaultMessage.Kind
        let at: Date
        let network: String
        let chat: String
        let person: String?
    }

    private struct Evidence: Codable {
        let message: VaultMessage
        let person: String?
        let verified: Date
    }

    private struct Stored: Codable {
        let row: Row
        let sealed: Data
    }

    private let directory: URL
    private let key: any VaultKey
    private let scope: String
    private var period: UUID?
    private var marker: URL { directory.appendingPathComponent("enabled") }

    static func digest(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    // A locked startup must not call this. Only a confirmed unpair can keep no scope.
    static func sweep(
        root: URL, keeping: MessageVault?, forget: (String) throws -> Void = { try EnclaveVaultKey(scope: $0).forget() }
    ) throws {
        let files = FileManager.default
        guard files.fileExists(atPath: root.path) else { return }
        let properties: Set<URLResourceKey> = [.isDirectoryKey, .isSymbolicLinkKey]
        for folder in try files.contentsOfDirectory(at: root, includingPropertiesForKeys: Array(properties)) {
            let id = folder.lastPathComponent
            guard id != keeping?.scope, id.wholeMatch(of: /[0-9a-f]{64}/) != nil else { continue }
            let attributes = try folder.resourceValues(forKeys: properties)
            guard attributes.isDirectory == true, attributes.isSymbolicLink == false else { continue }
            try forget(id)
            try files.removeItem(at: folder)
        }
    }

    init(root: URL, origin: String, client: String, testingKey: (any VaultKey)? = nil, visit: VaultVisit? = nil) throws
    {
        guard !origin.isEmpty, !client.isEmpty else { throw VaultFailure.unavailable }
        scope = Self.digest("\(origin.utf8.count):\(origin)\(client)")
        directory = root.appendingPathComponent(scope, isDirectory: true)
        key = testingKey ?? EnclaveVaultKey(scope: scope, visit: visit)
    }

    func resume() throws {
        guard period == nil, FileManager.default.fileExists(atPath: marker.path) else { return }
        guard try Data(contentsOf: marker) == Data(scope.utf8) else { throw VaultFailure.unavailable }
        period = UUID()
    }

    func enable(reason: String) throws {
        guard period == nil else { return }
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var policy = URLResourceValues()
        policy.isExcludedFromBackup = true
        try folder.setResourceValues(policy)
        // Retry interrupted enrollment only when there is no protected state to lose.
        if try FileManager.default.contentsOfDirectory(atPath: folder.path).isEmpty { try key.enroll() }
        let proof = Data(UUID().uuidString.utf8)
        guard try key.open(key.seal(proof), reason: reason) == proof else { throw VaultFailure.unavailable }
        try Task.checkCancellation()
        try Data(scope.utf8).write(to: marker, options: .atomic)
        period = UUID()
    }

    func disable() throws {
        period = nil
        if FileManager.default.fileExists(atPath: marker.path) { try FileManager.default.removeItem(at: marker) }
    }

    func forget() throws {
        try disable()
        try key.forget()
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }

    func ticket() -> UUID? { period }

    nonisolated func identifier(_ ref: String) -> String { Self.digest(scope + ref) }

    nonisolated func row(_ message: VaultMessage, person: String?) -> Row {
        let network = message.id.source
        return Row(
            id: Self.digest(scope + message.id.description), kind: message.kind, at: message.at,
            network: ["whatsapp", "telegram", "imessage", "signal", "messenger"].contains(network) ? network : "chat",
            chat: Self.digest(scope + message.chat.description), person: person.map { Self.digest(scope + $0) })
    }

    private func url(_ id: String) throws -> URL {
        guard id.wholeMatch(of: /[0-9a-f]{64}/) != nil else { throw VaultFailure.stale }
        return directory.appendingPathComponent(id).appendingPathExtension("sealed")
    }

    private func stored(_ id: String) throws -> Stored {
        let record = try JSONDecoder().decode(Stored.self, from: Data(contentsOf: url(id)))
        guard record.row.id == id else { throw VaultFailure.stale }
        return record
    }

    func rows() throws -> [Row] {
        guard period != nil else { return [] }
        return try storedRows()
    }

    private func storedRows() throws -> [Row] {
        try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "sealed" }
            .map { try stored($0.deletingPathExtension().lastPathComponent).row }
            .sorted { $0.at > $1.at }
    }

    func invalidate(_ refs: Set<String>) throws {
        guard !refs.isEmpty, FileManager.default.fileExists(atPath: directory.path) else { return }
        if period != nil { period = UUID() }
        let ids = Set(refs.map { Self.digest(scope + $0) })
        for row in try storedRows()
        where ids.contains(row.id) || ids.contains(row.chat) || row.person.map(ids.contains) == true {
            try FileManager.default.removeItem(at: url(row.id))
        }
    }

    private func save(_ message: VaultMessage, person: String?, ticket: UUID) throws {
        let label = row(message, person: person)
        let file = try url(label.id)
        let evidence = Evidence(message: message, person: person, verified: Date())
        let sealed = try key.seal(JSONEncoder().encode(evidence))
        let bytes = try JSONEncoder().encode(Stored(row: label, sealed: sealed))
        try Task.checkCancellation()
        guard period == ticket else { throw VaultFailure.stale }
        try bytes.write(to: file, options: .atomic)
    }

    func capture(_ page: ChatPage, ticket: UUID) throws {
        guard period == ticket else { throw VaultFailure.stale }
        for item in page.messages {
            if let message = VaultMessage.read(item, in: page) {
                try save(message, person: page.chat.personNotify?.person, ticket: ticket)
            } else {
                let file = try url(Self.digest(scope + item.id.description))
                if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
            }
        }
    }

    func open(
        _ label: Row, reason: String, preserve: VaultRecovery? = nil,
        current: @Sendable (MessageRef) async throws -> ChatPage
    ) async throws -> (message: VaultMessage, prepared: VaultRecovery.Record?, offlineVerified: Date?) {
        guard let ticket = period else { throw VaultFailure.stale }
        let record = try stored(label.id)
        let data = try key.open(record.sealed, reason: reason)
        let evidence = try JSONDecoder().decode(Evidence.self, from: data)
        let original = evidence.message
        guard row(original, person: evidence.person) == label, record.row == label else { throw VaultFailure.stale }
        try Task.checkCancellation()
        let page: ChatPage
        do {
            page = try await current(original.id)
        } catch MCPError.offline, MCPError.unreachable {
            try Task.checkCancellation()
            guard preserve == nil, original.value != nil, ticket == period,
                try stored(label.id).sealed == record.sealed
            else { throw VaultFailure.stale }
            return (original, nil, evidence.verified)
        } catch let error as MCPError {
            if case .refused(let text) = error, text.hasPrefix("no chat Messaging lists holds "),
                ticket == period, try stored(label.id).sealed == record.sealed
            {
                try FileManager.default.removeItem(at: url(label.id))
            }
            throw error
        }
        try Task.checkCancellation()
        guard ticket == period, try stored(label.id).sealed == record.sealed else { throw VaultFailure.stale }
        guard
            let match = page.messages.first(where: { $0.id == original.id }),
            let checked = VaultMessage.read(match, in: page, explicit: preserve != nil),
            checked.chat == original.chat, checked.at == original.at
        else {
            try FileManager.default.removeItem(at: url(label.id))
            throw VaultFailure.stale
        }
        if let preserve {
            if let value = original.value,
                checked != original || checked.value.map({ Data($0.utf8) }) != Data(value.utf8)
            {
                try FileManager.default.removeItem(at: url(label.id))
                if checked.kind == original.kind {
                    try save(checked, person: page.chat.personNotify?.person, ticket: ticket)
                }
            }
            switch (original.kind, checked.kind) {
            case (.phraseReference, .phraseCopy), (.keyReference, .keyCopy):
                break
            default: guard checked.kind == original.kind else { throw VaultFailure.stale }
            }
            let prepared = try preserve.seal(checked, verified: Date())
            return (checked, prepared, nil)
        }
        guard checked == original, checked.value.map({ Data($0.utf8) }) == original.value.map({ Data($0.utf8) })
        else {
            try FileManager.default.removeItem(at: url(label.id))
            throw VaultFailure.stale
        }
        try save(checked, person: page.chat.personNotify?.person, ticket: ticket)
        return (original, nil, nil)
    }
}
