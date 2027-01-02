import Foundation
import LifeWire
import LocalAuthentication
import MacLink

extension VaultSync {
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

    static func checkUpload(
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

    static func importItem(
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
