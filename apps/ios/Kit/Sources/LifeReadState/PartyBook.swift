import LifeWire
import Foundation
import Observation
/// Parties by ref (`byRef`), their `pictures`, and `generation`; `startOver` ends a pairing.
@MainActor @Observable
public final class PartyBook {
    public private(set) var byRef: [String: Party] = [:]
    public let pictures: PictureCache
    @ObservationIgnored public let generation: PairingGeneration
    @ObservationIgnored private var readAt: [String: Date] = [:]
    @ObservationIgnored private let maxEntries: Int
    @ObservationIgnored private var insertionOrder: [String] = []

    /// `maxEntries` caps `byRef` (default 1_000).
    public init(pictures: PictureCache, generation: PairingGeneration, maxEntries: Int = 1_000) {
        (self.pictures, self.generation, self.maxEntries) = (pictures, generation, maxEntries)
    }

    /// Keeps parties a read at `at` names unless a newer read gave them; pictures while `pairing` holds.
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

    /// Ends the pairing and clears parties.
    public func startOver() {
        generation.next()
        (byRef, readAt, insertionOrder) = ([:], [:], [])
        pictures.forgetAsked()
    }
}
