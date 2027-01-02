import Foundation
import LifeWire
import LocalAuthentication
import MacLink
import Observation

/// Keep only labels in SwiftUI. The reviewed values and recovery keys die with this visit.
@preconcurrency @MainActor @Observable public final class VaultSync {
    public struct Row: Identifiable {
        public enum State { case local, computer, synced, conflict, duplicate, duplicateMatch, expired }
        public let id: UUID
        public let title: String
        public let state: State
        public var isNew: Bool { state == .local || state == .computer }
    }

    public enum Action { case newItems, upload(UUID), download(UUID), delete(UUID) }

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

        var title: String {
            switch local?.item ?? remote {
            case .login(let login): "\(login.origin.text) · \(login.account)"
            case .card(let card): "\(card.face.brand) •••• \(card.face.lastFour) · \(card.expiry.typed)"
            default: ""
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

    public private(set) var busy = false
    public private(set) var failure: String?
    public private(set) var recovery: String?
    public private(set) var previousRecoveryKey: String?
    public private(set) var nextRecovery: String?
    public private(set) var needsKey = false
    public private(set) var hasRememberedKey = false
    public private(set) var rememberKey = false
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

    public init(keyStore: VaultSyncKeyStore = VaultSyncKeyStore()) {
        self.keyStore = keyStore
        authenticate = { context in
            try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: context.localizedReason)
        }
    }

    init(
        keyStore: VaultSyncKeyStore = VaultSyncKeyStore(),
        authenticate: @escaping @MainActor (LAContext) async throws -> Bool
    ) {
        self.keyStore = keyStore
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
        entry: String? = nil, action: Action? = nil, useRemembered: Bool = false
    ) async {
        guard !busy, pendingWrite == nil else { return }
        guard let paired = current(), pairing == nil || paired == pairing else {
            close()
            failure = "Connect to your paired computer and try again."
            return
        }
        let context = LAContext()
        context.localizedReason = "Sync your Vault with your computer"
        active = context
        pairing = paired
        busy = true
        failure = nil
        defer {
            context.invalidate()
            if active === context { busy = false; active = nil }
        }

        func check() throws {
            guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
        }
        @MainActor func readHost() async throws -> CodeSaves? {
            try check()
            let snapshot: CodeSaves?
            do { snapshot = try await api.readVaultItems(for: paired.target) } catch { throw VaultSyncError.offline }
            try check()
            if snapshot == nil && hasComputerCopy { throw VaultSyncError.stale }
            if snapshot != nil { hasComputerCopy = true }
            return snapshot
        }
        var attemptedWrite = false
        do {
            do {
                guard try await authenticate(context) else { throw VaultSyncError.authentication }
            } catch { throw VaultSyncError.authentication }
            try check()
            context.interactionNotAllowed = true
            let host = try await readHost()
            try check()
            if useRemembered, let host {
                switch await keyStore.read(for: paired.target, vault: host.vault, reason: "Open your Vault sync key") {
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
                    failure = "Your remembered key was removed because biometrics changed. Enter your recovery key."
                    return
                case .cancelled:
                    throw VaultSyncError.authentication
                }
            } else if let entry {
                let parsed = try VaultItemsKey(entry)
                guard recovery == nil || recovery == entry, host != nil || recovery != nil else {
                    throw VaultSyncError.key
                }
                key = parsed
            }
            guard let key else {
                reviewedSnapshot = host
                needsKey = true
                hasRememberedKey = host.flatMap { keyStore.presence(for: paired.target, vault: $0.vault) } == true
                recovery = host == nil ? VaultItemsKey(version: .v2).recovery : nil
                return
            }
            // Authenticate and validate every remote record (including deletion markers) before filtering for display.
            let allLive = try key.open(host)
            keyVersion = key.version == .v2 ? "v2" : "v1"
            if entry != nil && rememberKey && keyStore.canRemember {
                hasRememberedKey = keyStore.save(key, for: paired.target)
            } else if let host {
                hasRememberedKey = keyStore.presence(for: paired.target, vault: host.vault) == true
            }
            func supported(_ records: [(record: CodeSaves.Record, item: VaultItem)]) -> [(id: String, item: VaultItem)]
            {
                records.compactMap { entry in
                    if case .card = entry.item, cards == nil { return nil }
                    return (entry.record.id, entry.item)
                }
            }
            needsKey = false
            recovery = nil
            let local = try await Self.readLocal(logins, cards, context, check)
            try check()
            let latest = try Entry.reconcile(local, supported(allLive))
            guard let action else { present(latest, snapshot: host); return }
            let changes = try selected(action, latest)
            guard try await readHost() == host else { throw VaultSyncError.stale }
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
                        if let previous = item.revision {
                            nextRecords.removeAll { $0.id == previous }
                        }
                        nextRecords.append(try key.seal(local.item))
                    case .download, .newItems:
                        throw VaultSyncError.stale
                    }
                }
                let replacement = CodeSaves(vault: key.vault, records: nextRecords, deleted: [])
                let write = PendingWrite(
                    expected: host, replacement: replacement, key: key, nextKey: nil, forgetsReplacedKey: false)
                attemptedWrite = true
                do {
                    try await api.replaceVaultItems(
                        .init(expected: host, replacement: replacement), for: paired.target)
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
            let updated = try await readHost()
            try check()
            let updatedLive = try key.open(updated)
            let after = try await Self.readLocal(logins, cards, context, check)
            try check()
            present(try Entry.reconcile(after, supported(updatedLive)), snapshot: updated)
        } catch {
            guard active === context else { return }
            if current() != paired { close(); return }
            switch error {
            case VaultSyncError.key:
                key = nil
                keyVersion = nil
                if let recovery, entry == recovery { self.recovery = nil }
                needsKey = true
                failure = "That key doesn’t match. Check every character and try again."
            case VaultSyncError.authentication: failure = "Unlock your device to sync. Try again."
            case VaultSyncError.stale: failure = "Your Vault changed. Review it again before copying."
            case VaultSyncError.local: failure = "Couldn’t read or save an item in Keychain. Unlock and review again."
            case VaultSyncError.offline:
                failure = "Can’t read your computer’s Vault. Check the connection and try again."
            case VaultSyncError.unconfirmed:
                failure = "Couldn’t confirm the change. Check status before trying again."
            default: failure = "Couldn’t verify the encrypted copies. Check your computer’s Vault."
            }
            if pendingWrite == nil {
                rows = nil
                reviewed = [:]
                reviewedSnapshot = nil
            }
            if attemptedWrite && pendingWrite == nil {
                failure = (failure ?? "") + " Some items may already have synced."
            }
        }
    }

    public func confirmRotation(
        api: any LifeAPI, logins: SavedLogins, cards: SavedCards?, current: () -> PairedLife?, entry: String
    ) async {
        guard !busy, pendingWrite == nil, isRotating, let currentKey = key, let targetKey = nextKey,
            let paired = current(),
            pairing == nil || paired == pairing
        else { return }
        guard entry == targetKey.recovery else {
            failure = "Enter the exact new key to confirm you saved it."
            return
        }
        let context = LAContext()
        context.localizedReason = "Rotate your Vault sync key"
        active = context
        busy = true
        failure = nil
        defer {
            context.invalidate()
            if active === context { busy = false; active = nil }
        }
        do {
            guard try await authenticate(context) else { throw VaultSyncError.authentication }
            guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
            let host = try await api.readVaultItems(for: paired.target)
            guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
            guard let host, host == reviewedSnapshot else { throw VaultSyncError.stale }
            let live = try currentKey.open(host)
            let resealed = try live.map { try targetKey.seal($0.item) }
            let replacement = CodeSaves(vault: targetKey.vault, records: resealed, deleted: [])
            let write = PendingWrite(
                expected: host, replacement: replacement, key: currentKey, nextKey: targetKey, forgetsReplacedKey: true)
            do {
                try await api.replaceVaultItems(.init(expected: host, replacement: replacement), for: paired.target)
            } catch {
                guard active === context, current() == paired, !Task.isCancelled else { return }
                pendingWrite = write
                pendingResolution = .checking
                failure = "Couldn’t confirm the key rotation. Keep both keys and check status."
                return
            }
            guard active === context, current() == paired, !Task.isCancelled else { return }
            finishWrite(write, paired: paired)
            let updated = try await api.readVaultItems(for: paired.target)
            let updatedLive = try targetKey.open(updated)
            context.interactionNotAllowed = true
            let local = try await Self.readLocal(logins, cards, context) {
                guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
            }
            let filtered = updatedLive.compactMap { entry -> (id: String, item: VaultItem)? in
                if case .card = entry.item, cards == nil { return nil }
                return (entry.record.id, entry.item)
            }
            guard active === context, current() == paired, !Task.isCancelled else { return }
            present(try Entry.reconcile(local, filtered), snapshot: updated)
        } catch VaultSyncError.authentication {
            failure = "Unlock your device to rotate the key. Try again."
        } catch VaultSyncError.stale {
            failure = "Your Vault changed. Review it again before rotating."
        } catch {
            failure = "Couldn’t rotate your Vault sync key. Keep both keys and try again."
        }
    }

    public func confirmReset(
        api: any LifeAPI, logins: SavedLogins, cards: SavedCards?, current: () -> PairedLife?, entry: String
    ) async {
        guard !busy, pendingWrite == nil, isResetting, let expected = resetExpected, let targetKey = nextKey,
            let paired = current(),
            pairing == nil || paired == pairing
        else { return }
        guard entry == targetKey.recovery else {
            failure = "Enter the exact new key to confirm you saved it."
            return
        }
        let context = LAContext()
        context.localizedReason = "Reset encrypted copies on your computer"
        active = context
        busy = true
        failure = nil
        defer {
            context.invalidate()
            if active === context { busy = false; active = nil }
        }
        do {
            guard try await authenticate(context) else { throw VaultSyncError.authentication }
            guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
            let host = try await api.readVaultItems(for: paired.target)
            guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
            guard host == expected else { throw VaultSyncError.stale }
            let replacement = CodeSaves(vault: targetKey.vault, records: [], deleted: [])
            let write = PendingWrite(
                expected: expected, replacement: replacement, key: key ?? targetKey, nextKey: targetKey,
                forgetsReplacedKey: true)
            do {
                try await api.replaceVaultItems(
                    .init(expected: expected, replacement: replacement), for: paired.target)
            } catch {
                guard active === context, current() == paired, !Task.isCancelled else { return }
                pendingWrite = write
                pendingResolution = .checking
                failure = "Couldn’t confirm the reset. Keep both keys and check status."
                return
            }
            guard active === context, current() == paired, !Task.isCancelled else { return }
            finishWrite(write, paired: paired)
            let updated = try await api.readVaultItems(for: paired.target)
            let updatedLive = try targetKey.open(updated)
            context.interactionNotAllowed = true
            let local = try await Self.readLocal(logins, cards, context) {
                guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
            }
            let filtered = updatedLive.compactMap { entry -> (id: String, item: VaultItem)? in
                if case .card = entry.item, cards == nil { return nil }
                return (entry.record.id, entry.item)
            }
            guard active === context, current() == paired, !Task.isCancelled else { return }
            present(try Entry.reconcile(local, filtered), snapshot: updated)
        } catch VaultSyncError.authentication {
            failure = "Unlock your device to reset your computer’s copies. Try again."
        } catch VaultSyncError.stale {
            failure = "Your Vault changed. Review it again before resetting."
        } catch {
            failure = "Couldn’t reset your computer’s copies. Try again."
        }
    }

    public func resolvePending(
        api: any LifeAPI, logins: SavedLogins, cards: SavedCards?, current: () -> PairedLife?,
        retryIfUnchanged: Bool = false
    ) async {
        guard !busy, let write = pendingWrite, let paired = current(), pairing == nil || paired == pairing else {
            return
        }
        let context = LAContext()
        context.localizedReason = "Check your Vault sync status"
        active = context
        busy = true
        failure = nil
        defer {
            context.invalidate()
            if active === context { busy = false; active = nil }
        }
        do {
            guard try await authenticate(context) else { throw VaultSyncError.authentication }
            guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
            let latestHost = try await api.readVaultItems(for: paired.target)
            guard active === context, current() == paired, !Task.isCancelled else { throw VaultSyncError.stale }
            if latestHost == write.replacement {
                let winningKey = write.nextKey ?? write.key
                let live = try winningKey.open(latestHost)
                guard active === context, current() == paired, !Task.isCancelled else { return }
                finishWrite(write, paired: paired)
                context.interactionNotAllowed = true
                let local = try await Self.readLocal(logins, cards, context) {
                    guard active === context, current() == paired, !Task.isCancelled else {
                        throw VaultSyncError.stale
                    }
                }
                let filtered = live.compactMap { entry -> (id: String, item: VaultItem)? in
                    if case .card = entry.item, cards == nil { return nil }
                    return (entry.record.id, entry.item)
                }
                guard active === context, current() == paired, !Task.isCancelled else { return }
                present(try Entry.reconcile(local, filtered), snapshot: latestHost)
                return
            }
            if latestHost == write.expected {
                if retryIfUnchanged {
                    do {
                        try await api.replaceVaultItems(
                            .init(expected: write.expected, replacement: write.replacement), for: paired.target)
                    } catch {
                        guard active === context, current() == paired, !Task.isCancelled else { return }
                        pendingResolution = .checking
                        failure = "Still couldn’t confirm the change. Keep both keys and check status again."
                        return
                    }
                    let winningKey = write.nextKey ?? write.key
                    guard active === context, current() == paired, !Task.isCancelled else { return }
                    finishWrite(write, paired: paired)
                    let updated = write.replacement
                    let live = try winningKey.open(updated)
                    context.interactionNotAllowed = true
                    let local = try await Self.readLocal(logins, cards, context) {
                        guard active === context, current() == paired, !Task.isCancelled else {
                            throw VaultSyncError.stale
                        }
                    }
                    let filtered = live.compactMap { entry -> (id: String, item: VaultItem)? in
                        if case .card = entry.item, cards == nil { return nil }
                        return (entry.record.id, entry.item)
                    }
                    guard active === context, current() == paired, !Task.isCancelled else { return }
                    present(try Entry.reconcile(local, filtered), snapshot: updated)
                } else {
                    pendingResolution = .retryable
                    failure = "The change did not go through. You can safely retry."
                }
                return
            }
            pendingResolution = .needsReload
            failure = "Your computer’s Vault has a different state. Keep both keys, then reload to review."
        } catch VaultSyncError.authentication {
            failure = "Unlock your device to check status. Try again."
        } catch {
            guard active === context, current() == paired, pendingWrite != nil else { return }
            pendingResolution = .needsReload
            failure = "Couldn’t verify your computer’s Vault. Keep both keys and try checking status again."
        }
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
    }

    private func present(_ entries: [Entry], snapshot: CodeSaves?) {
        reviewed = [:]
        reviewedSnapshot = snapshot
        var counts: [String: Int] = [:]
        rows = entries.map { item in
            let id = UUID()
            reviewed[id] = item
            counts[item.title, default: 0] += 1
            let index = counts[item.title] ?? 1
            return Row(id: id, title: item.title + (index > 1 ? " (\(index))" : ""), state: item.state)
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

    private static func readLocal(
        _ logins: SavedLogins, _ cards: SavedCards?, _ context: LAContext, _ check: () throws -> Void
    ) async throws -> [Local] {
        guard let saved = logins.available(requireComplete: true) else { throw VaultSyncError.local }
        var result: [Local] = []
        for login in saved {
            try check()
            guard let password = await logins.password(for: login, reason: context.localizedReason, context: context)
            else { throw VaultSyncError.local }
            let value = ImportCandidate(origin: login.origin, account: login.account, password: password)
            result.append(Local(ref: login.ref, item: .login(value)))
        }
        if let cards {
            try check()
            guard let held = cards.available(requireComplete: true) else { throw VaultSyncError.local }
            for saved in held {
                try check()
                guard
                    let card = await cards.card(
                        saved, reason: context.localizedReason, now: Date(timeIntervalSince1970: 0), context: context),
                    card.face == saved.face
                else { throw VaultSyncError.local }
                result.append(Local(ref: saved.ref, item: .card(card)))
            }
            try check()
            guard cards.available(requireComplete: true) == held else { throw VaultSyncError.stale }
        }
        try check()
        guard logins.available(requireComplete: true) == saved else { throw VaultSyncError.stale }
        return result
    }

    private static func checkUpload(
        _ local: Local, _ logins: SavedLogins, _ cards: SavedCards?, _ context: LAContext
    ) async throws {
        switch local.item {
        case .login(let login):
            guard let saved = logins.available(requireComplete: true)?.first(where: { $0.ref == local.ref }),
                saved.origin == login.origin, saved.account == login.account,
                let password = await logins.password(for: saved, reason: context.localizedReason, context: context),
                password.utf8.elementsEqual(login.password.utf8)
            else { throw VaultSyncError.stale }
        case .card:
            guard let cards, let saved = cards.available(requireComplete: true)?.first(where: { $0.ref == local.ref }),
                let card = await cards.card(
                    saved, reason: context.localizedReason, now: Date(timeIntervalSince1970: 0), context: context),
                VaultItem.card(card) == local.item
            else { throw VaultSyncError.stale }
        case .deleted: throw VaultSyncError.stale
        }
    }

    private static func importItem(
        _ entry: Entry, _ logins: SavedLogins, _ cards: SavedCards?, _ context: LAContext
    ) -> Bool {
        switch (entry.remote, entry.local?.item) {
        case (.login(let value), .login(let old)):
            return logins.saveFromSync(value, replacing: entry.local.map { ($0.ref, old.password) }, context: context)
        case (.login(let value), nil):
            return logins.saveFromSync(value, replacing: nil, context: context)
        case (.card(let value), .card(let old)):
            return cards?.saveFromSync(value, replacing: entry.local.map { ($0.ref, old) }, context: context) == true
        case (.card(let value), nil):
            return cards?.saveFromSync(value, replacing: nil, context: context) == true
        default: return false
        }
    }
}
