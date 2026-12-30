import CryptoKit
import Foundation
import LifeWire

actor MessageVault {
    struct Row: Codable, Equatable, Sendable {
        let id: String
        let kind: VaultMessage.Kind
        let at: Date
        let network: String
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

    init(root: URL, origin: String, client: String, testingKey: (any VaultKey)? = nil) throws {
        guard !origin.isEmpty, !client.isEmpty else { throw VaultFailure.unavailable }
        scope = Self.digest("\(origin.utf8.count):\(origin)\(client)")
        directory = root.appendingPathComponent(scope, isDirectory: true)
        key = testingKey ?? EnclaveVaultKey(scope: scope)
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

    private func row(_ message: VaultMessage) -> Row {
        let network = message.id.source
        return Row(
            id: Self.digest(scope + message.id.description), kind: message.kind, at: message.at,
            network: ["whatsapp", "telegram", "imessage", "signal", "messenger"].contains(network) ? network : "chat")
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
        return try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "sealed" }
            .map { try stored($0.deletingPathExtension().lastPathComponent).row }
            .sorted { $0.at > $1.at }
    }

    private func save(_ message: VaultMessage, ticket: UUID) throws {
        let label = row(message)
        let file = try url(label.id)
        if !label.kind.isCopy, FileManager.default.fileExists(atPath: file.path),
            try stored(label.id).row.kind.isCopy
        {
            return
        }
        let sealed = try key.seal(JSONEncoder().encode(message))
        let bytes = try JSONEncoder().encode(Stored(row: label, sealed: sealed))
        try Task.checkCancellation()
        guard period == ticket else { throw VaultFailure.stale }
        try bytes.write(to: file, options: .atomic)
    }

    func capture(_ page: ChatPage, ticket: UUID) throws {
        guard period == ticket else { throw VaultFailure.stale }
        for item in page.messages {
            if let message = VaultMessage.read(item, in: page) { try save(message, ticket: ticket) }
        }
    }

    func open(
        _ label: Row, reason: String, preserve: VaultRecovery? = nil,
        current: @Sendable (MessageRef) async throws -> ChatPage
    ) async throws -> (message: VaultMessage, prepared: VaultRecovery.Record?) {
        guard let ticket = period else { throw VaultFailure.stale }
        let record = try stored(label.id)
        let data = try key.open(record.sealed, reason: reason)
        let original = try JSONDecoder().decode(VaultMessage.self, from: data)
        guard row(original) == label, record.row == label else { throw VaultFailure.stale }
        try Task.checkCancellation()
        let page = try await current(original.id)
        try Task.checkCancellation()
        guard ticket == period, try stored(label.id).sealed == record.sealed,
            let match = page.messages.first(where: { $0.id == original.id }),
            let checked = VaultMessage.read(match, in: page, explicit: preserve != nil || label.kind.isCopy),
            checked.chat == original.chat, checked.at == original.at
        else { throw VaultFailure.stale }
        if let preserve {
            switch (original.kind, checked.kind) {
            case (.phraseReference, .phraseCopy), (.phraseCopy, .phraseCopy),
                (.keyReference, .keyCopy), (.keyCopy, .keyCopy):
                break
            default: guard checked.kind == original.kind else { throw VaultFailure.stale }
            }
            let prepared = try preserve.seal(checked, verified: Date())
            try save(checked, ticket: ticket)
            return (checked, prepared)
        }
        guard checked == original, checked.value.map({ Data($0.utf8) }) == original.value.map({ Data($0.utf8) })
        else { throw VaultFailure.stale }
        return (original, nil)
    }
}
