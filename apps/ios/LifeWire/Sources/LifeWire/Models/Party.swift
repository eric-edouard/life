import Foundation
import Wire

/// Someone Life has a ref for, a person or an organization, as every read names them (`Party`, `memory/party.ts`).
public struct Party: Decodable, Sendable, Equatable {
    public enum Kind: String, UnknownTolerant, Sendable {
        case person, organization
        case unknown
    }

    /// A picture they show, fetched by its id (`read_people_and_organization_pictures`).
    public struct Picture: Decodable, Sendable, Equatable {
        public let id: String

        /// An id is its bytes' digest, 32 hex digits: never a path.
        public static func isID(_ id: String) -> Bool { id.count == 32 && id.allSatisfy(\.isHexDigit) }

        /// Where the phone keeps the picture `id` names, in `directory` (`PictureCache`).
        public static func file(_ id: String, in directory: URL) -> URL { directory.appending(path: id + ".jpg") }
    }

    public let ref: String
    public let name: String
    public let kind: Kind
    /// What they are to him, one line, when Life knows it.
    public let line: String?
    public let picture: Picture?

    /// The first words of `line`, for the top of a page someone beside him may read: his note may go on to private
    /// things.
    public var shortLine: String? {
        guard let line else { return nil }
        let end = line.firstMatch(of: #/[,;:.\/()\[\]\n—]| [-–] /#)?.range.lowerBound
        let first = line[..<(end ?? line.endIndex)].trimmingCharacters(in: .whitespaces)
        return first.isEmpty ? nil : first
    }
    /// The whole `line`, when its first words leave some of it out: it stands lower down.
    public var lineBelow: String? { line == shortLine ? nil : line }

    /// The same party showing another of their pictures (none: their initials), as his picture sheet draws each.
    public func showing(_ pictureID: String?) -> Self {
        Self(ref: ref, name: name, kind: kind, line: line, picture: pictureID.map(Picture.init))
    }

    /// The owner himself, as every read names him (`OWNER`, `memory/read-truth.ts`).
    public var isOwner: Bool { ref == Self.owner.ref }

    /// Him, as an answer naming him ("It's me" on a voice card): his ref is all Life reads.
    public static let owner = Self(ref: "person:me", name: "Me", kind: .person, line: nil, picture: nil)
}

/// A read that names parties: the phone keeps each by its ref (`LifeStore.parties`) and fetches their pictures.
public protocol NamesParties {
    var parties: [Party] { get }
}

/// A read's answer text as its value: JSON (`JSONDecoder.wire`) by default.
public protocol ParsedRead: Sendable {
    static func parsed(_ text: String) throws -> Self
}

extension ParsedRead where Self: Decodable {
    public static func parsed(_ text: String) throws -> Self {
        try JSONDecoder.wire.decode(Self.self, from: Data(text.utf8))
    }
}

/// A read Life versions (`read_life_conversation`): asked again with `ifNot` its
/// `version` (nil in a read kept before Life sent one), Life answers only `{version, unchanged: true}` while nothing
/// changed.
public protocol VersionedRead {
    var version: String? { get }
}

extension VersionedRead {
    /// Whether `text`, read with `ifNot` this read's version, says nothing changed: this read holds.
    public func isUnchanged(by text: String) -> Bool {
        guard let version, let answer = try? JSONDecoder().decode(Unchanged.self, from: Data(text.utf8)) else {
            return false
        }
        return answer.unchanged && answer.version == version
    }
}

/// Life's answer to a versioned read asked `ifNot` its version, while nothing changed.
private struct Unchanged: Decodable {
    let unchanged: Bool
    let version: String
}

extension PendingOwnerRequests: ParsedRead, VersionedRead {}
extension Matter: ParsedRead {}
extension RegisteredAgents: ParsedRead {}
extension PeopleList: ParsedRead {}
extension PersonNow: ParsedRead {}

extension RequestForOwner: NamesParties {
    public var parties: [Party] {
        namingSuggestions + [networkIdentity?.party, mailParty, matter?.onlyParty].compactMap(\.self)
            + (confirm ?? []).flatMap(\.parties)
    }
}

extension PendingOwnerRequests: NamesParties {
    public var parties: [Party] { requestsForOwner.flatMap(\.parties) }
}

extension MatterRow: NamesParties {
    public var parties: [Party] {
        [people?.owedTo, people?.waitingOn, people?.with, people?.told].flatMap { $0 ?? [] }
    }
}

extension ProjectInFull: NamesParties {
    public var parties: [Party] { matters.flatMap(\.parties) }
}

extension Matter: NamesParties {
    public var parties: [Party] {
        row.parties + steps.compactMap(\.with) + requestsForOwner.flatMap(\.parties) + agents.flatMap(\.parties)
    }
}

extension RegisteredAgent: NamesParties {
    public var parties: [Party] {
        wakesOn.compactMap { if case .message(let message) = $0 { message.party } else { nil } }
    }
}

/// A link's page names no one the phone keeps.
extension LifeLinkRead: NamesParties {
    public var parties: [Party] { [] }
}

extension RegisteredAgents: NamesParties {
    public var parties: [Party] { agents.flatMap(\.parties) }
}
