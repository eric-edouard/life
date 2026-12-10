import Foundation
import Timeline

/// Every open incident but `unreadablePage` blocks ACK at its index. Only a matching replay (`repaired`) or the owner
/// closes one.
public enum IncidentKind: String, Sendable {
    /// The Pendant reported a page unreadable or corrupt. Its audio is lost; the page is already a recorded gap with
    /// the raw envelope as evidence, so it never blocks ACK. Open until the owner has seen it (`gap`), so a lost page
    /// is never silent. (Before held pages, pages we couldn't decode were recorded this way too.)
    case unreadablePage
    /// A replayed key arrived with a different device time or payload. The owner picks the copy to keep.
    case replayConflict
    /// Stored bytes no longer match their receipt, until a replay repairs them.
    case checksumMismatch
    /// Audio we can't decrypt. Kept on the Pendant until the owner accepts it as a gap.
    case encryptedAudio
    /// A page we can't decode. Kept on the Pendant until the owner accepts it as a gap, or the page arrives readable
    /// (`repaired`).
    case undecodablePage
}

public enum IncidentResolution: String, Sendable {
    /// A replay matching the receipt's hash replaced rotted stored bytes, or a page held as undecodable arrived
    /// readable and was stored. Automatic.
    case repaired
    /// Owner, replay conflict: the stored page stays; the replay's bytes stay as the incident's evidence.
    case storedCopy
    /// Owner, replay conflict: the replay becomes the stored page; the old bytes become the incident's evidence.
    case replayCopy
    /// Owner, held page (encrypted or undecodable): recorded as a gap with the page as evidence, so ACK may pass it.
    /// Owner, unreadable page: seen; it stays a gap.
    case gap
}

public struct StorageIncident: Sendable, Equatable {
    public var id: Int64
    public var kind: IncidentKind
    public var key: PageKey
    public var detail: String
    /// The copy that isn't the stored page: a conflicting replay, the replaced original, or encrypted bytes.
    public var evidence: Data?
    public var recordedAt: Date
    public var resolution: IncidentResolution?
}
