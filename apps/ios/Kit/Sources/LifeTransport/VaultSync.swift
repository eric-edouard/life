import Foundation
import LifeWire
import LocalAuthentication
import MacLink
import Observation

/// Keep only labels in SwiftUI. The reviewed values and recovery keys die with this visit.
@preconcurrency @MainActor @Observable public final class VaultSync {
    public struct Row: Identifiable, Equatable {
        public enum State: Equatable { case local, computer, synced, conflict, duplicate, duplicateMatch, expired }
        public enum Kind: Equatable { case login, card }
        public let id: UUID
        /// Groups copies of the same item (e.g. duplicate computer revisions) without exposing secrets.
        public let itemID: String
        public let kind: Kind
        public let name: String
        public let detail: String
        public var title: String { detail.isEmpty ? name : "\(name), \(detail)" }
        public let state: State
        public var isNew: Bool { state == .local || state == .computer }
    }

    public enum Action { case newItems, upload(UUID), download(UUID), delete(UUID) }

    public enum KeySource: Equatable, Sendable {
        case manual(String)
        case remembered
        case cloud
    }

    public enum PendingResolution: Equatable {
        case checking
        case retryable
        case needsReload
    }

    struct Local: Equatable {
        let ref: Data
        let item: VaultItem
    }

    struct Entry: Equatable {
        let local: Local?
        let remote: VaultItem?
        let revision: String?
        let state: Row.State

        var kind: Row.Kind {
            switch local?.item ?? remote {
            case .card: .card
            default: .login
            }
        }

        var itemIdentity: VaultItem.Identity? {
            (local?.item ?? remote)?.identity
        }

        var cardGroupKey: String? {
            guard case .card(let card) = local?.item ?? remote else { return nil }
            return "\(card.face.brand)|\(card.face.lastFour)"
        }

        func display(cardOrdinal: Int?) -> (name: String, detail: String) {
            switch local?.item ?? remote {
            case .login(let login):
                return (login.origin.text, login.account)
            case .card(let card):
                let base = "\(card.face.brand) ending \(card.face.lastFour)"
                let name = cardOrdinal.map { "\(base), card \($0)" } ?? base
                return (name, "Expires \(card.expiry.typed)")
            default:
                return ("", "")
            }
        }

        static func reconcile(_ local: [Local], _ remote: [(id: String, item: VaultItem)]) throws -> [Entry] {
            var held: [VaultItem.Identity: Local] = [:]
            for value in local {
                guard held.updateValue(value, forKey: value.item.identity) == nil else { throw VaultSyncError.local }
            }
            let groups = Dictionary(grouping: remote, by: { $0.item.identity })
            var result = local.filter { local in
                if case .card(let card) = local.item, card.expiry.isPast(Date()) { return false }
                return groups[local.item.identity] == nil
            }.map {
                Entry(local: $0, remote: nil, revision: nil, state: .local)
            }
            for (id, item) in remote {
                let match = held[item.identity]
                let state: Row.State
                if case .card(let card) = item, card.expiry.isPast(Date()) {
                    state = .expired
                } else if groups[item.identity]?.count != 1 {
                    state = match?.item == item ? .duplicateMatch : .duplicate
                } else if let match {
                    state = match.item == item ? .synced : .conflict
                } else {
                    state = .computer
                }
                result.append(Entry(local: match, remote: item, revision: id, state: state))
            }
            return result
        }
    }

    private struct PendingWrite {
        let expected: CodeSaves?
        let replacement: CodeSaves
        let key: VaultItemsKey
        let nextKey: VaultItemsKey?
        let forgetsReplacedKey: Bool
    }

    private struct RunContext {
        let api: any LifeAPI
        let logins: SavedLogins
        let cards: SavedCards?
        let paired: PairedLife
        let context: LAContext
    }

    public private(set) var busy = false
    public private(set) var failure: String?
    public private(set) var recovery: String?
    public private(set) var previousRecoveryKey: String?
    public private(set) var nextRecovery: String?
    public private(set) var needsKey = false
    public private(set) var hasRememberedKey = false
    public private(set) var rememberKey = false
    public private(set) var hasCloudKey = false
    public private(set) var syncKeyInCloud = false
    public private(set) var isRotating = false
    public private(set) var isResetting = false
    public private(set) var pendingResolution: PendingResolution?
    public private(set) var rows: [Row]?
    public private(set) var keyVersion: String?
    public var canRememberKey: Bool { keyStore.canRemember }
    public var canRotate: Bool { key != nil && hasComputerCopy && !isRotating && !isResetting && pendingWrite == nil }
    public var canReset: Bool {
        hasComputerCopy && reviewedSnapshot != nil && !isRotating && !isResetting && pendingWrite == nil
    }
    /// How many reviewed items exist only on the computer, when known.
    public var computerOnlyCount: Int {
        rows?.filter { $0.state == .computer }.count ?? 0
    }

    @ObservationIgnored private var reviewed: [UUID: Entry] = [:]
    @ObservationIgnored private var reviewedSnapshot: CodeSaves?
    @ObservationIgnored private var key: VaultItemsKey?
    @ObservationIgnored private var nextKey: VaultItemsKey?
    @ObservationIgnored private var resetExpected: CodeSaves?
    @ObservationIgnored private var pendingWrite: PendingWrite?
    @ObservationIgnored private var hasComputerCopy = false
    @ObservationIgnored private var pairing: PairedLife?
    @ObservationIgnored private var active: LAContext?
    @ObservationIgnored private let authenticate: @MainActor (LAContext) async throws -> Bool
    @ObservationIgnored private let keyStore: VaultSyncKeyStore
    @ObservationIgnored private let cloudKeyStore: VaultCloudKeyStore
    @ObservationIgnored private let deviceName: String

    public init(
        keyStore: VaultSyncKeyStore = VaultSyncKeyStore(),
        cloudKeyStore: VaultCloudKeyStore = VaultCloudKeyStore(),
        deviceName: String = "device"
    ) {
        self.keyStore = keyStore
        self.cloudKeyStore = cloudKeyStore
        self.deviceName = deviceName
        authenticate = { context in
            try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: context.localizedReason)
        }
    }

    init(
        keyStore: VaultSyncKeyStore = VaultSyncKeyStore(),
        cloudKeyStore: VaultCloudKeyStore = VaultCloudKeyStore(),
        deviceName: String = "device",
        authenticate: @escaping @MainActor (LAContext) async throws -> Bool
    ) {
        self.keyStore = keyStore
        self.cloudKeyStore = cloudKeyStore
        self.deviceName = deviceName
        self.authenticate = authenticate
    }

    public func close() {
        active?.invalidate()
        active = nil
        busy = false
        hasComputerCopy = false
        pairing = nil
        key = nil
        nextKey = nil
        resetExpected = nil
        pendingWrite = nil
        pendingResolution = nil
        isRotating = false
        isResetting = false
        needsKey = false
        hasRememberedKey = false
        rememberKey = false
        hasCloudKey = false
        syncKeyInCloud = false
        recovery = nil
        previousRecoveryKey = nil
        nextRecovery = nil
        failure = nil
        rows = nil
        keyVersion = nil
        reviewed = [:]
        reviewedSnapshot = nil
    }

    public func setRememberKey(_ enabled: Bool, current: () -> PairedLife?) {
        rememberKey = enabled
        guard let paired = current(), let key else { return }
        if enabled {
            if keyStore.save(key, for: paired.target) {
                hasRememberedKey = true
            } else {
                rememberKey = false
            }
        } else {
            keyStore.forget(for: paired.target, vault: key.vault)
            hasRememberedKey = false
        }
    }

    public func setSyncKeyInCloud(_ enabled: Bool) {
        syncKeyInCloud = enabled
        guard let key else { return }
        if enabled {
            if cloudKeyStore.save(key) {
                hasCloudKey = true
                failure = nil
            } else {
                syncKeyInCloud = false
                failure = "Couldn’t save the key to iCloud Keychain."
            }
        } else {
            if cloudKeyStore.forget(vault: key.vault) {
                hasCloudKey = false
                failure = nil
            } else {
                syncKeyInCloud = true
                hasCloudKey = true
                failure = "Couldn’t remove the key from iCloud Keychain. It is still there."
            }
        }
    }

    public func beginRotation() {
        guard canRotate, let currentKey = key else { return }
        let fresh = VaultItemsKey(version: .v2)
        nextKey = fresh
        previousRecoveryKey = currentKey.recovery
        nextRecovery = fresh.recovery
        isRotating = true
        failure = nil
    }

    public func beginReset() {
        guard canReset, let snapshot = reviewedSnapshot else { return }
        let fresh = VaultItemsKey(version: .v2)
        nextKey = fresh
        resetExpected = snapshot
        previousRecoveryKey = key?.recovery
        nextRecovery = fresh.recovery
        isResetting = true
        failure = nil
    }

    public func cancelRotationOrReset() {
        guard pendingWrite == nil else { return }
        isRotating = false
        isResetting = false
        nextKey = nil
        resetExpected = nil
        previousRecoveryKey = nil
        nextRecovery = nil
        failure = nil
    }

    public func run(
        api: any LifeAPI, logins: SavedLogins, cards: SavedCards?, current: () -> PairedLife?,
        keySource: KeySource? = nil, action: Action? = nil
    ) async {
        guard !busy, pendingWrite == nil else { return }
        guard let paired = current(), pairing == nil || paired == pairing else {
            close()
            failure = "Connect to your paired computer and try again."
            return
        }
        let context = startSession(reason: "Sync your Vault with your computer")
        pairing = paired
        defer { endSession(context) }
        let session = RunContext(api: api, logins: logins, cards: cards, paired: paired, context: context)
        func check() throws { try verifyActive(context, paired: paired, current: current) }
        var attemptedWrite = false
        do {
            try await authenticateSession(context, paired: paired, current: current)
            let host = try await readHost(session, check: check)
            switch keySource {
            case .remembered:
                if let host {
                    switch await keyStore.read(
                        for: paired.target, vault: host.vault, reason: "Open your Vault sync key")
                    {
                    case .read(let loaded):
                        try check()
                        key = loaded
                        hasRememberedKey = true
                        rememberKey = true
                    case .gone:
                        try check()
                        hasRememberedKey = false
                        rememberKey = false
                        needsKey = true
                        let checkName = ProcessInfo.processInfo.isMacCatalystApp ? "Touch ID" : "Face ID"
                        failure = "\(checkName) changed, so the remembered key was removed. Type your recovery key."
                        return
                    case .cancelled: throw VaultSyncError.authentication
                    }
                }
            case .cloud:
                if let host {
                    switch cloudKeyStore.read(for: host.vault) {
                    case .read(let loaded):
                        try check()
                        key = loaded
                        hasCloudKey = true
                        syncKeyInCloud = true
                    case .gone:
                        try check()
                        hasCloudKey = false
                        syncKeyInCloud = false
                        needsKey = true
                        failure = "Your recovery key isn’t in iCloud Keychain. Type it instead."
                        return
                    }
                }
            case .manual(let entry):
                let normalized = VaultItemsKey.normalize(entry)
                let parsed = try VaultItemsKey(normalized)
                guard recovery == nil || recovery == normalized, host != nil || recovery != nil else {
                    throw VaultSyncError.key
                }
                key = parsed
            case nil: break
            }
            guard let key else {
                reviewedSnapshot = host
                needsKey = true
                hasRememberedKey = host.flatMap { keyStore.presence(for: paired.target, vault: $0.vault) } == true
                hasCloudKey = host.flatMap { cloudKeyStore.presence(for: $0.vault) } == true
                recovery = host == nil ? VaultItemsKey(version: .v2).recovery : nil
                return
            }
            // Authenticate and validate every remote record (including deletion markers) before filtering for display.
            let allLive = try key.open(host)
            keyVersion = key.version == .v2 ? "v2" : "v1"
            if case .manual = keySource, rememberKey && keyStore.canRemember {
                hasRememberedKey = keyStore.save(key, for: paired.target)
            } else if let host {
                hasRememberedKey = keyStore.presence(for: paired.target, vault: host.vault) == true
            }
            if case .manual = keySource, syncKeyInCloud {
                if cloudKeyStore.save(key) {
                    hasCloudKey = true
                } else {
                    hasCloudKey = false
                    syncKeyInCloud = false
                    failure = "Couldn’t save the key to iCloud Keychain."
                }
            } else {
                let cloudPresent = cloudKeyStore.presence(for: key.vault) == true
                hasCloudKey = cloudPresent
                syncKeyInCloud = cloudPresent
            }
            needsKey = false
            recovery = nil
            let local = try await Self.readLocal(logins, cards, context, check)
            try check()
            let latest = try Entry.reconcile(local, Self.filterSupported(allLive, includeCards: cards != nil))
            guard let action else { present(latest, snapshot: host); return }
            let changes = try selected(action, latest)
            guard try await readHost(session, check: check) == host else { throw VaultSyncError.stale }
            // Import from the just-verified snapshot before any upload can suspend the batch.
            let downloads = changes.filter {
                if case .download = $0.0 { return true }
                return false
            }
            let remoteChanges = changes.filter {
                if case .download = $0.0 { return false }
                return true
            }
            for (_, item) in downloads {
                await Task.yield()
                try check()
                attemptedWrite = true
                guard Self.importItem(item, logins, cards, context) else { throw VaultSyncError.local }
            }
            if !remoteChanges.isEmpty {
                // Start from all authenticated live records so unsupported cards, expired cards and duplicates stay intact.
                var nextRecords = allLive.map(\.record)
                for (direction, item) in remoteChanges {
                    await Task.yield()
                    try check()
                    switch direction {
                    case .delete:
                        guard let previous = item.revision else { throw VaultSyncError.stale }
                        nextRecords.removeAll { $0.id == previous }
                    case .upload:
                        guard let local = item.local else { throw VaultSyncError.stale }
                        try await Self.checkUpload(local, logins, cards, context)
                        try check()
                        if let previous = item.revision { nextRecords.removeAll { $0.id == previous } }
                        nextRecords.append(try key.seal(local.item))
                    case .download, .newItems: throw VaultSyncError.stale
                    }
                }
                let replacement = CodeSaves(vault: key.vault, records: nextRecords, deleted: [])
                let write = PendingWrite(
                    expected: host, replacement: replacement, key: key, nextKey: nil, forgetsReplacedKey: false)
                attemptedWrite = true
                do {
                    try await api.replaceVaultItems(
                        .init(expected: host, replacement: replacement), for: paired.target)
                } catch is VaultSyncPayloadTooLarge {
                    try check()
                    pendingWrite = nil
                    pendingResolution = nil
                    throw VaultSyncError.full
                } catch {
                    try check()
                    pendingWrite = write
                    previousRecoveryKey = key.recovery
                    pendingResolution = .checking
                    throw VaultSyncError.unconfirmed
                }
                try check()
                hasComputerCopy = true
            }
            let updated = try await readHost(session, check: check)
            let updatedLive = try key.open(updated)
            let after = try await Self.readLocal(logins, cards, context, check)
            try check()
            present(
                try Entry.reconcile(after, Self.filterSupported(updatedLive, includeCards: cards != nil)),
                snapshot: updated)
        } catch {
            guard active === context else { return }
            if current() != paired { close(); return }
            switch error {
            case VaultSyncError.key:
                key = nil
                keyVersion = nil
                if let recovery, case .manual(let entry) = keySource, VaultItemsKey.normalize(entry) == recovery {
                    self.recovery = nil
                }
                needsKey = true
                failure =
                    "That key doesn’t match. Check every character and try again. If it came from Codes and passwords, it opens those, not these."
            case VaultSyncError.authentication:
                failure = "Unlock your \(deviceName) to sync. Try again."
            case VaultSyncError.stale:
                failure = "Your Vault changed. Compare again."
            case VaultSyncError.local:
                failure = "Couldn’t read or save an item in Keychain. Unlock and compare again."
            case VaultSyncError.offline:
                failure = "Can’t read your computer’s Vault. Check the connection and try again."
            case VaultSyncError.full:
                failure = "Your computer’s Vault is full. Delete a computer copy before adding more."
            case VaultSyncError.unconfirmed:
                failure = "Couldn’t confirm the change. Check status before trying again."
            default:
                failure =
                    attemptedWrite
                    ? "Some items may already have copied. Compare again."
                    : "Couldn’t verify the encrypted copies. Nothing was changed."
            }
            if pendingWrite == nil && (error as? VaultSyncError) != .full {
                rows = nil
                reviewed = [:]
                reviewedSnapshot = nil
            }
            if attemptedWrite && pendingWrite == nil && (error as? VaultSyncError) != .full
                && (error as? VaultSyncError) != .corrupt
            {
                failure = "Some items may already have copied. Compare again."
            }
        }
    }

    public func confirmRotation(
        api: any LifeAPI, logins: SavedLogins, cards: SavedCards?, current: () -> PairedLife?, entry: String
    ) async {
        guard !busy, pendingWrite == nil, isRotating, let currentKey = key, let targetKey = nextKey,
            let paired = current(), pairing == nil || paired == pairing
        else { return }
        guard VaultItemsKey.normalize(entry) == targetKey.recovery else {
            failure = "That key doesn’t match. Check every character and try again."
            return
        }
        let context = startSession(reason: "Change your Vault recovery key")
        defer { endSession(context) }
        let session = RunContext(api: api, logins: logins, cards: cards, paired: paired, context: context)
        func check() throws { try verifyActive(context, paired: paired, current: current) }
        do {
            try await authenticateSession(context, paired: paired, current: current)
            let host = try await readHost(session, check: check)
            guard let host, host == reviewedSnapshot else { throw VaultSyncError.stale }
            let resealed = try currentKey.open(host).map { try targetKey.seal($0.item) }
            let replacement = CodeSaves(vault: targetKey.vault, records: resealed, deleted: [])
            let write = PendingWrite(
                expected: host, replacement: replacement, key: currentKey, nextKey: targetKey, forgetsReplacedKey: true)
            try await commitWrite(
                write, in: session,
                unconfirmedMessage: "Couldn’t confirm the change. Keep both keys and check status.", check: check)
        } catch {
            guard active === context, current() == paired, !Task.isCancelled else { return }
            switch error {
            case VaultSyncError.authentication:
                failure = "Unlock your \(deviceName) to sync. Try again."
            case VaultSyncError.stale: failure = "Your Vault changed. Compare again."
            case VaultSyncError.full:
                failure = "Your computer’s Vault is full. Delete a computer copy before adding more."
            default: failure = "Couldn’t change your recovery key. Keep both keys and try again."
            }
        }
    }

    public func confirmReset(
        api: any LifeAPI, logins: SavedLogins, cards: SavedCards?, current: () -> PairedLife?, entry: String
    ) async {
        guard !busy, pendingWrite == nil, isResetting, let expected = resetExpected, let targetKey = nextKey,
            let paired = current(), pairing == nil || paired == pairing
        else { return }
        guard VaultItemsKey.normalize(entry) == targetKey.recovery else {
            failure = "That key doesn’t match. Check every character and try again."
            return
        }
        let context = startSession(reason: "Erase encrypted copies on your computer")
        defer { endSession(context) }
        let session = RunContext(api: api, logins: logins, cards: cards, paired: paired, context: context)
        func check() throws { try verifyActive(context, paired: paired, current: current) }
        do {
            try await authenticateSession(context, paired: paired, current: current)
            guard try await readHost(session, check: check) == expected else { throw VaultSyncError.stale }
            let replacement = CodeSaves(vault: targetKey.vault, records: [], deleted: [])
            let write = PendingWrite(
                expected: expected, replacement: replacement, key: key ?? targetKey, nextKey: targetKey,
                forgetsReplacedKey: true)
            try await commitWrite(
                write, in: session,
                unconfirmedMessage: "Couldn’t confirm the erase. Keep both keys and check status.",
                check: check)
        } catch {
            guard active === context, current() == paired, !Task.isCancelled else { return }
            switch error {
            case VaultSyncError.authentication:
                failure = "Unlock your \(deviceName) to sync. Try again."
            case VaultSyncError.stale: failure = "Your Vault changed. Compare again."
            case VaultSyncError.full:
                failure = "Your computer’s Vault is full. Delete a computer copy before adding more."
            default: failure = "Couldn’t erase your computer’s copies. Try again."
            }
        }
    }

    public func resolvePending(
        api: any LifeAPI, logins: SavedLogins, cards: SavedCards?, current: () -> PairedLife?,
        retryIfUnchanged: Bool = false
    ) async {
        guard !busy, let write = pendingWrite, let paired = current(), pairing == nil || paired == pairing else {
            return
        }
        let context = startSession(reason: "Check your Vault sync status")
        defer { endSession(context) }
        let session = RunContext(api: api, logins: logins, cards: cards, paired: paired, context: context)
        func check() throws { try verifyActive(context, paired: paired, current: current) }
        do {
            try await authenticateSession(context, paired: paired, current: current)
            let latestHost = try await readHost(session, check: check)
            if latestHost == write.replacement {
                try await finishAndReconcile(write, snapshot: latestHost, in: session, check: check)
            } else if latestHost == write.expected {
                if retryIfUnchanged {
                    try await commitWrite(
                        write, snapshot: write.replacement, in: session,
                        unconfirmedMessage: "Still couldn’t confirm the change. Keep both keys and check status again.",
                        check: check)
                } else {
                    pendingResolution = .retryable
                    failure = "The change did not go through. You can safely try again."
                }
            } else {
                pendingResolution = .needsReload
                failure = "Your computer has something else now. Keep both keys, then compare again."
            }
        } catch VaultSyncError.authentication {
            guard active === context else { return }
            failure = "Unlock your device to check status. Try again."
        } catch {
            guard active === context, current() == paired, !Task.isCancelled else { return }
            if pendingWrite != nil {
                pendingResolution = .needsReload
                failure = "Couldn’t verify your computer’s Vault. Keep both keys and try checking status again."
            } else {
                rows = nil
                reviewed = [:]
                reviewedSnapshot = nil
                failure = "The change synced, but couldn’t refresh your Vault. Review sync again."
            }
        }
    }

    private func startSession(reason: String) -> LAContext {
        let context = LAContext()
        context.localizedReason = reason
        active = context
        busy = true
        failure = nil
        return context
    }

    private func endSession(_ context: LAContext) {
        context.invalidate()
        if active === context { busy = false; active = nil }
    }

    private func authenticateSession(
        _ context: LAContext, paired: PairedLife, current: () -> PairedLife?
    ) async throws {
        do {
            guard try await authenticate(context) else { throw VaultSyncError.authentication }
        } catch { throw VaultSyncError.authentication }
        try verifyActive(context, paired: paired, current: current)
        context.interactionNotAllowed = true
    }

    private func verifyActive(_ context: LAContext, paired: PairedLife, current: () -> PairedLife?) throws {
        guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
    }

    private func commitWrite(
        _ write: PendingWrite, snapshot: CodeSaves? = nil, in session: RunContext, unconfirmedMessage: String,
        check: () throws -> Void
    ) async throws {
        do {
            try await session.api.replaceVaultItems(
                .init(expected: write.expected, replacement: write.replacement), for: session.paired.target)
        } catch is VaultSyncPayloadTooLarge {
            try check()
            pendingWrite = nil
            pendingResolution = nil
            throw VaultSyncError.full
        } catch {
            try check()
            pendingWrite = write
            pendingResolution = .checking
            failure = unconfirmedMessage
            return
        }
        try await finishAndReconcile(write, snapshot: snapshot, in: session, check: check)
    }

    private func readHost(_ session: RunContext, check: () throws -> Void) async throws -> CodeSaves? {
        try check()
        let snapshot: CodeSaves?
        do { snapshot = try await session.api.readVaultItems(for: session.paired.target) } catch {
            throw VaultSyncError.offline
        }
        try check()
        if snapshot == nil && hasComputerCopy { throw VaultSyncError.stale }
        if snapshot != nil { hasComputerCopy = true }
        return snapshot
    }

    private func finishAndReconcile(
        _ write: PendingWrite, snapshot: CodeSaves?, in session: RunContext, check: () throws -> Void
    ) async throws {
        let winningKey = write.nextKey ?? write.key
        let resolved: CodeSaves?
        let live: [(record: CodeSaves.Record, item: VaultItem)]
        if let snapshot {
            live = try winningKey.open(snapshot)
            try check()
            finishWrite(write, paired: session.paired)
            resolved = snapshot
        } else {
            try check()
            finishWrite(write, paired: session.paired)
            resolved = try await readHost(session, check: check)
            live = try winningKey.open(resolved)
        }
        let local = try await Self.readLocal(session.logins, session.cards, session.context, check)
        try check()
        present(
            try Entry.reconcile(local, Self.filterSupported(live, includeCards: session.cards != nil)),
            snapshot: resolved)
    }

    private func finishWrite(_ write: PendingWrite, paired: PairedLife) {
        let winningKey = write.nextKey ?? write.key
        if write.forgetsReplacedKey, let replacedVault = write.expected?.vault {
            keyStore.forget(for: paired.target, vault: replacedVault)
        }
        key = winningKey
        needsKey = false
        recovery = nil
        keyVersion = winningKey.version == .v2 ? "v2" : "v1"
        hasComputerCopy = true
        pendingWrite = nil
        pendingResolution = nil
        isRotating = false
        isResetting = false
        nextKey = nil
        resetExpected = nil
        previousRecoveryKey = nil
        nextRecovery = nil
        if rememberKey && keyStore.canRemember {
            hasRememberedKey = keyStore.save(winningKey, for: paired.target)
        } else {
            hasRememberedKey = keyStore.presence(for: paired.target, vault: winningKey.vault) == true
        }
        // Save the new cloud key before deleting the replaced vault's key so an interruption never orphans the new vault.
        if syncKeyInCloud {
            if cloudKeyStore.save(winningKey) {
                hasCloudKey = true
            } else {
                hasCloudKey = false
                syncKeyInCloud = false
            }
        } else {
            hasCloudKey = cloudKeyStore.presence(for: winningKey.vault) == true
        }
        if write.forgetsReplacedKey, let replacedVault = write.expected?.vault, replacedVault != winningKey.vault {
            cloudKeyStore.forget(vault: replacedVault)
        }
    }

    private func present(_ entries: [Entry], snapshot: CodeSaves?) {
        reviewed = [:]
        reviewedSnapshot = snapshot
        // Assign an opaque per-visit itemID per VaultItem.Identity (never exposing card numbers) and compute
        // presentation-time card ordinals across distinct cards sharing (brand, lastFour).
        var itemIDs: [VaultItem.Identity: String] = [:]
        var distinctCardIdentities: [String: [VaultItem.Identity]] = [:]
        for entry in entries {
            guard let identity = entry.itemIdentity else { continue }
            if itemIDs[identity] == nil {
                itemIDs[identity] = "item-\(itemIDs.count)"
                if let group = entry.cardGroupKey {
                    distinctCardIdentities[group, default: []].append(identity)
                }
            }
        }
        var cardOrdinals: [VaultItem.Identity: Int] = [:]
        for identities in distinctCardIdentities.values where identities.count > 1 {
            for (index, identity) in identities.enumerated() {
                cardOrdinals[identity] = index + 1
            }
        }
        rows = entries.map { item in
            let id = UUID()
            reviewed[id] = item
            let identity = item.itemIdentity
            let itemID = identity.flatMap { itemIDs[$0] } ?? id.uuidString
            let ordinal = identity.flatMap { cardOrdinals[$0] }
            let words = item.display(cardOrdinal: ordinal)
            return Row(
                id: id, itemID: itemID, kind: item.kind, name: words.name, detail: words.detail, state: item.state)
        }
    }

    private func selected(_ action: Action, _ latest: [Entry]) throws -> [(Action, Entry)] {
        let byRevision = Dictionary(
            uniqueKeysWithValues: latest.compactMap { item in
                item.revision.map { ($0, item) }
            })
        let byRef = Dictionary(
            uniqueKeysWithValues: latest.compactMap { item in
                item.state == .local ? item.local.map { ($0.ref, item) } : nil
            })
        func checked(_ id: UUID) throws -> Entry {
            guard let prior = reviewed[id],
                let now = prior.revision.flatMap({ byRevision[$0] }) ?? prior.local.flatMap({ byRef[$0.ref] }),
                prior == now
            else { throw VaultSyncError.stale }
            return prior
        }
        switch action {
        case .newItems:
            return try (rows ?? []).filter(\.isNew).map { row in
                (row.state == .local ? .upload(row.id) : .download(row.id), try checked(row.id))
            }
        case .upload(let id), .download(let id), .delete(let id):
            let item = try checked(id)
            switch action {
            case .upload where item.state == .local || item.state == .conflict,
                .download where item.state == .computer || item.state == .conflict || item.state == .duplicate,
                .delete where item.revision != nil:
                return [(action, item)]
            default: throw VaultSyncError.stale
            }
        }
    }
}
