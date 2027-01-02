import Foundation
import LifeWire

/// Uploading and downloading thread attachments, artifact previews, card drafts and review files.
public protocol LifeFilesAPI: Sendable {
    /// Upload the file at `file` to `target` for the next ask, or for `chat`, which must take it (`POST /files`), and return
    /// its file ID; `sent` hears the bytes gone so far.
    func uploadFile(
        _ file: URL, type: String, chat: ChatRef?, for target: PairingTarget,
        sent: @escaping @Sendable (Int64) -> Void
    ) async throws -> String
    /// A file an entry of his thread shows (`GET /files/<id>`), bound to `target`: its caller's, to move or delete.
    func readFile(_ id: String, for target: PairingTarget) async throws -> URL
    /// Fetches and verifies one private artifact preview over the paired channel (`GET /artifacts/<id>/revisions/<rev>/...`).
    func readArtifactPreview(_ ref: ArtifactRef, for target: PairingTarget) async throws -> ArtifactPreviewPayload
    /// The `index`th file of card `card`'s draft (`GET /files/<card>/<index>`), bound to `target`: its caller's, to move
    /// or delete; with `thumb`, a picture of it for a tile (`?form=thumb`: a photo as it is, a video's poster frame).
    func readCardFile(_ card: String, index: Int, thumb: Bool, for target: PairingTarget) async throws -> URL
    /// The `index`th review/proof file of card `card` (`GET /files/<card>/review/<index>`), bound to `target`.
    func readReviewFile(_ card: String, index: Int, thumb: Bool, for target: PairingTarget) async throws -> URL
}
