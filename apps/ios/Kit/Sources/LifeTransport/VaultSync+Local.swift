import Foundation
import LifeWire
import LocalAuthentication
import MacLink

extension VaultSync {
    struct Entry: Equatable {
        let local: Local?
        let remote: VaultItem?
        let revision: String?
        let state: Row.State

        // Distinct computer copies have their own revisions. Local items have unique identities.
        enum Locator: Hashable {
            case computer(String)
            case device(VaultItem.Identity?)
        }

        var locator: Locator {
            if let revision { return .computer(revision) }
            return .device(itemIdentity)
        }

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

    static func filterSupported(
        _ records: [(record: CodeSaves.Record, item: VaultItem)], includeCards: Bool
    ) -> [(id: String, item: VaultItem)] {
        records.compactMap { entry in
            if case .card = entry.item, !includeCards { return nil }
            return (entry.record.id, entry.item)
        }
    }

    static func readLocal(
        _ logins: SavedLogins, _ cards: SavedCards?, _ context: LAContext, _ check: () throws -> Void
    ) async throws -> [Local] {
        guard let saved = await logins.readAvailableMetadata(requireComplete: true) else { throw VaultSyncError.local }
        var result: [Local] = []
        for login in saved {
            await Task.yield()
            try check()
            guard let password = await logins.password(for: login, reason: context.localizedReason, context: context)
            else { throw VaultSyncError.local }
            let value = ImportCandidate(origin: login.origin, account: login.account, password: password)
            result.append(Local(ref: login.ref, item: .login(value)))
        }
        if let cards {
            try check()
            guard let held = await cards.readAvailableMetadata(requireComplete: true) else {
                throw VaultSyncError.local
            }
            for saved in held {
                await Task.yield()
                try check()
                guard
                    let card = await cards.card(
                        saved, reason: context.localizedReason, now: Date(timeIntervalSince1970: 0), context: context),
                    card.face == saved.face
                else { throw VaultSyncError.local }
                result.append(Local(ref: saved.ref, item: .card(card)))
            }
            try check()
            guard await cards.readAvailableMetadata(requireComplete: true) == held else { throw VaultSyncError.stale }
        }
        try check()
        guard await logins.readAvailableMetadata(requireComplete: true) == saved else { throw VaultSyncError.stale }
        return result
    }

    static func checkUpload(
        _ local: Local, _ logins: SavedLogins, _ cards: SavedCards?, _ context: LAContext,
        _ check: () throws -> Void
    ) async throws {
        switch local.item {
        case .login(let login):
            let rows = await logins.readAvailableMetadata(requireComplete: true)
            try check()
            guard let saved = rows?.first(where: { $0.ref == local.ref }),
                saved.origin == login.origin, saved.account == login.account,
                let password = await logins.password(for: saved, reason: context.localizedReason, context: context),
                password.utf8.elementsEqual(login.password.utf8)
            else { throw VaultSyncError.stale }
        case .card:
            guard let cards else { throw VaultSyncError.stale }
            let rows = await cards.readAvailableMetadata(requireComplete: true)
            try check()
            guard let saved = rows?.first(where: { $0.ref == local.ref }),
                let card = await cards.card(
                    saved, reason: context.localizedReason, now: Date(timeIntervalSince1970: 0), context: context),
                VaultItem.card(card) == local.item
            else { throw VaultSyncError.stale }
        case .deleted: throw VaultSyncError.stale
        }
    }

    static func importItem(
        _ entry: Entry, _ logins: SavedLogins, _ cards: SavedCards?, _ context: LAContext, _ check: () throws -> Void
    ) async throws -> Bool {
        switch (entry.remote, entry.local?.item) {
        case (.login(let value), .login(let old)):
            return try await logins.saveFromSync(
                value, replacing: entry.local.map { ($0.ref, old.password) }, context: context, check: check)
        case (.login(let value), nil):
            return try await logins.saveFromSync(
                value, replacing: nil, context: context, check: check)
        case (.card(let value), .card(let old)):
            return try await cards?.saveFromSync(
                value, replacing: entry.local.map { ($0.ref, old) }, context: context, check: check) == true
        case (.card(let value), nil):
            return try await cards?.saveFromSync(
                value, replacing: nil, context: context, check: check) == true
        default: return false
        }
    }
}
