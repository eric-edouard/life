import LifeWire
import Foundation
import Observation

/// Everyone the reads name, by ref, as the newest read gives them, and their pictures (`pictures`). A pairing with
/// another Life starts it over (`startOver`), and a read begun under the last pairing changes nothing: a read takes the
/// generation when it starts (`generation.current`) and hands it back to `remember`.
@MainActor @Observable
public final class PartyBook {
    public private(set) var byRef: [String: Party] = [:]
    public let pictures: PictureCache
    @ObservationIgnored public let generation: PairingGeneration
    @ObservationIgnored private var readAt: [String: Date] = [:]
    @ObservationIgnored private let maxEntries: Int
    @ObservationIgnored private var insertionOrder: [String] = []

    public init(pictures: PictureCache, generation: PairingGeneration, maxEntries: Int = 1_000) {
        (self.pictures, self.generation, self.maxEntries) = (pictures, generation, maxEntries)
    }

    /// Keeps each party a read answered `at` names unless a newer read already gave them; pictures while `pairing` holds.
    @discardableResult
    public func remember(_ named: [Party], at: Date, pairing: Int) -> Task<Void, Never>? {
        guard pairing == generation.current else { return nil }
        for party in named {
            if let newer = readAt[party.ref], at < newer { continue }
            readAt[party.ref] = at
            if byRef[party.ref] != party {
                if byRef[party.ref] == nil { insertionOrder.append(party.ref) }
                byRef[party.ref] = party
                while byRef.count > maxEntries, let evict = insertionOrder.first {
                    insertionOrder.removeFirst(); (byRef[evict], readAt[evict]) = (nil, nil)
                }
            }
        }
        let ids: [String] = named.compactMap(\.picture?.id)
        guard !ids.isEmpty else { return nil }
        let active: PairingGeneration = generation
        return Task { await pictures.want(ids) { active.current == pairing } }
    }

    /// Another Life is paired: the generation moves on, and no party of the last one stays.
    public func startOver() {
        generation.next(); (byRef, readAt, insertionOrder) = ([:], [:], []); pictures.clear()
    }

    /// Clears in-memory party metadata and hidden picture files without advancing pairing generation.
    public func clearMemory(removingPictureIDs ids: Set<String> = []) {
        (byRef, readAt, insertionOrder) = ([:], [:], [])
        pictures.dropMemory(removingDiskIDs: ids)
    }
}
