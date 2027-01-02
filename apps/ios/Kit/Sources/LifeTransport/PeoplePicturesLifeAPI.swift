import Foundation
import LifeWire

/// Fetching people, organization and group-chat pictures from the paired computer.
public protocol PeoplePicturesLifeAPI: Sendable {
    /// The pictures these ids name (a party's `picture.id`), at most 64 (`PictureCache`).
    func readPeopleAndOrganizationPictures(_ ids: [String]) async throws -> PersonPictures
    /// A notification's picture: from the Life its message was read with, and only while the words can wait for it.
    func readPeopleAndOrganizationPictures(
        _ ids: [String], for target: PairingTarget, timeout: TimeInterval
    ) async throws -> PersonPictures
}
