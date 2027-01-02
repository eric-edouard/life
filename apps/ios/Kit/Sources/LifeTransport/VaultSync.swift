import Foundation
import LifeWire
import LocalAuthentication
import MacLink
import Observation

/// Keep only labels in SwiftUI. The reviewed values and the recovery key die with this visit.
@preconcurrency @MainActor @Observable public final class VaultSync {
    public struct Row: Identifiable {
        public enum State { case local, computer, synced, conflict, duplicate, duplicateMatch, expired }
        public let id: UUID
        public let title: String
        public let state: State
        public var isNew: Bool { state == .local || state == .computer }
    }

    public enum Action { case newItems, upload(UUID), download(UUID), delete(UUID) }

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

    public private(set) var busy = false
    public private(set) var failure: String?
    public private(set) var recovery: String?
    public private(set) var needsKey = false
    public private(set) var rows: [Row]?
    @ObservationIgnored private var reviewed: [UUID: Entry] = [:]
    @ObservationIgnored private var key: VaultItemsKey?
    @ObservationIgnored private var hasComputerCopy = false
    @ObservationIgnored private var pairing: PairedLife?
    @ObservationIgnored private var active: LAContext?
    @ObservationIgnored private let authenticate: @MainActor (LAContext) async throws -> Bool

    public init() {
        authenticate = { context in
            try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: context.localizedReason)
        }
    }

    init(authenticate: @escaping @MainActor (LAContext) async throws -> Bool) { self.authenticate = authenticate }

    public func close() {
        active?.invalidate()
        active = nil
        busy = false
        hasComputerCopy = false
        pairing = nil
        key = nil
        needsKey = false
        recovery = nil
        failure = nil
        rows = nil
        reviewed = [:]
    }

    public func run(
        api: any LifeAPI, logins: SavedLogins, cards: SavedCards?, current: () -> PairedLife?,
        entry: String? = nil, action: Action? = nil
    ) async {
        guard !busy else { return }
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
            if let entry {
                let parsed = try VaultItemsKey(entry)
                guard recovery == nil || recovery == entry, host != nil || recovery != nil else {
                    throw VaultSyncError.key
                }
                key = parsed
            }
            guard let key else {
                needsKey = true
                recovery = host == nil ? VaultItemsKey().recovery : nil
                return
            }
            func supported(_ snapshot: CodeSaves?) throws -> [(id: String, item: VaultItem)] {
                try key.open(snapshot).filter { value in
                    if case .card = value.item { return cards != nil }
                    return true
                }
            }
            let remote = try supported(host)
            needsKey = false
            recovery = nil
            let local = try await Self.readLocal(logins, cards, context, check)
            try check()
            let latest = try Entry.reconcile(local, remote)
            guard let action else { present(latest); return }
            let changes = try selected(action, latest)
            guard try await readHost() == host else { throw VaultSyncError.stale }
            // Import from the just-verified snapshot before any upload can suspend the batch.
            for (direction, item) in changes.sorted(by: { $0.1.state == .computer && $1.1.state != .computer }) {
                await Task.yield()
                try check()
                switch direction {
                case .download:
                    attemptedWrite = true
                    guard Self.importItem(item, logins, cards, context) else { throw VaultSyncError.local }
                case .upload, .delete:
                    let value: VaultItem
                    if case .delete = direction, let previous = item.revision {
                        value = .deleted(previous)
                    } else if case .upload = direction, let local = item.local {
                        value = local.item
                    } else {
                        throw VaultSyncError.stale
                    }
                    if case .upload = direction, let local = item.local {
                        try await Self.checkUpload(local, logins, cards, context)
                        try check()
                    }
                    let change = CodeSaves.Change(
                        vault: key.vault, save: try key.seal(value), remove: item.revision,
                        create: hasComputerCopy ? nil : true)
                    attemptedWrite = true
                    do { try await api.changeVaultItems(change, for: paired.target) } catch {
                        throw VaultSyncError.unconfirmed
                    }
                    try check()
                    hasComputerCopy = true
                case .newItems: throw VaultSyncError.stale
                }
            }
            let updated = try await readHost()
            try check()
            let after = try await Self.readLocal(logins, cards, context, check)
            try check()
            present(try Entry.reconcile(after, supported(updated)))
        } catch {
            guard active === context else { return }
            if current() != paired { close() }
            switch error {
            case VaultSyncError.key:
                key = nil
                if let recovery, entry == recovery { self.recovery = nil }
                needsKey = true
                failure = "That key doesn’t match. Check all 43 characters."
            case VaultSyncError.authentication: failure = "Unlock your device to sync. Try again."
            case VaultSyncError.stale: failure = "Your Vault changed. Review it again before copying."
            case VaultSyncError.local: failure = "Couldn’t read or save an item in Keychain. Unlock and review again."
            case VaultSyncError.offline:
                failure = "Can’t read your computer’s Vault. Check the connection and try again."
            case VaultSyncError.unconfirmed:
                failure = "Couldn’t confirm the change. Review again to see what was saved."
            default: failure = "Couldn’t verify the encrypted copies. Check your computer’s Vault."
            }
            rows = nil
            reviewed = [:]
            if attemptedWrite {
                failure = (failure ?? "") + " Some items may already have synced."
            }
        }
    }

    private func present(_ entries: [Entry]) {
        reviewed = [:]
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
