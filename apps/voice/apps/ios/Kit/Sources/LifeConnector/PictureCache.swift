import Foundation
import ImageIO
import Observation

/// The pictures people and organizations show (`read_person_pictures`), on disk by id in the app group's caches, where
/// they have always been kept. An id names one picture's bytes, so a kept file is never stale
/// and is kept for good (the system may clear caches; a picture then comes again). Only the app fetches (`api`).
/// With no `directory`, pictures are held in memory only: a group chat's own picture never reaches the phone's disk (S1).
@MainActor @Observable
public final class PictureCache {
    /// The pictures on hand, by id. At most `capacity`: the least recently wanted goes first.
    public private(set) var shown: [String: Data] = [:]
    /// Each picture on hand decoded, off the main actor, by id: what a disc draws. None for bytes that aren't an image.
    public private(set) var images: [String: CGImage] = [:]

    @ObservationIgnored private let directory: URL?
    @ObservationIgnored private let api: (any LifeAPI)?
    @ObservationIgnored private let capacity: Int
    /// When each shown picture was last wanted (a tick of `wants`): the smallest goes first.
    @ObservationIgnored private var wantedAt: [String: Int] = [:]
    @ObservationIgnored private var wants = 0
    /// Ids asked of Life since launch, oldest first, so a picture Life does not have is asked once, not on every read.
    @ObservationIgnored private var asked: [String] = []
    @ObservationIgnored private var askedSet: Set<String> = []

    /// At most this many ids in one call (`MAX_IDS`, `host/http/tools/memory-read-tools.ts`).
    static let batch = 64
    /// Pictures held in memory: a screen draws a few dozen faces, so this keeps several screens' worth (a few MB of
    /// small JPEGs). One let go is read again from disk, or asked of Life again when it has no file, on its next want.
    public static let shownCapacity = 256
    /// Ids remembered as asked: one per face a pairing's reads named. Past this, the oldest is forgotten and costs at
    /// most one more call if it is wanted again; well above what a pairing's reads name, so in use it never is.
    static let askedCapacity = 4096

    public init(directory: URL?, api: (any LifeAPI)? = nil, capacity: Int = PictureCache.shownCapacity) {
        self.directory = directory
        self.api = api
        self.capacity = capacity
    }

    /// Puts the pictures `ids` name on hand: from disk, else from Life, in as few calls as the batch allows. A call that
    /// fails leaves its ids to the next want. Once `isCurrent` is false (the pairing it was asked under was replaced), it
    /// asks nothing more and leaves what is asked alone.
    public func want(_ ids: some Sequence<String>, while isCurrent: () -> Bool = { true }) async {
        var missing: [String] = []
        for id in Set(ids) where Self.isPictureID(id) {
            if shown[id] != nil {
                touch(id)
            } else if askedSet.contains(id) {
                continue
            } else if let file = file(id), let data = try? Data(contentsOf: file) {
                await show(data, as: id)
            } else {
                missing.append(id)
            }
        }
        guard let api, !missing.isEmpty, isCurrent() else { return }
        remember(asked: missing)
        for start in stride(from: 0, to: missing.count, by: Self.batch) {
            let ids = Array(missing[start..<min(start + Self.batch, missing.count)])
            guard isCurrent() else { return }
            guard let text = try? await api.readPersonPictures(ids),
                let read = try? JSONDecoder().decode(Read.self, from: Data(text.utf8))
            else {
                if isCurrent() { forget(asked: ids) }
                continue
            }
            if let directory {
                try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            }
            for picture in read.pictures where ids.contains(picture.id) {
                if let file = file(picture.id) { try? picture.data.write(to: file, options: .atomic) }
                await show(picture.data, as: picture.id)
            }
        }
    }

    /// Another Life is paired: what was asked of the last one is asked again. The files stay: an id names the bytes,
    /// whichever Life sent them.
    public func forgetAsked() { (asked, askedSet) = ([], []) }

    private func touch(_ id: String) {
        wants += 1
        wantedAt[id] = wants
    }

    /// Holds a picture, letting the least recently wanted go past `capacity`. One let go is no longer "asked", so its
    /// next want reads it again (from disk, else from Life).
    private func show(_ data: Data, as id: String) async {
        let image = await Self.decoded(data)
        shown[id] = data
        images[id] = image
        touch(id)
        while shown.count > capacity, let oldest = wantedAt.min(by: { $0.value < $1.value })?.key {
            shown[oldest] = nil
            images[oldest] = nil
            wantedAt[oldest] = nil
            forget(asked: [oldest])
        }
    }

    /// A picture's bytes as an image, decoded now and off the main actor, upright as its orientation says (as
    /// `UIImage(data:)` draws it); nil when they are no image.
    @concurrent private nonisolated static func decoded(_ data: Data) async -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
            let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let width = properties[kCGImagePropertyPixelWidth] as? Int,
            let height = properties[kCGImagePropertyPixelHeight] as? Int
        else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(width, height), kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    private func remember(asked ids: [String]) {
        for id in ids where askedSet.insert(id).inserted { asked.append(id) }
        if asked.count > Self.askedCapacity {
            let over = asked.count - Self.askedCapacity
            askedSet.subtract(asked.prefix(over))
            asked.removeFirst(over)
        }
    }

    private func forget(asked ids: [String]) {
        let gone = Set(ids).intersection(askedSet)
        guard !gone.isEmpty else { return }
        askedSet.subtract(gone)
        asked.removeAll(where: gone.contains)
    }

    private func file(_ id: String) -> URL? { directory?.appending(path: id + ".jpg") }

    /// A picture's id is its bytes' digest, 32 hex digits: never a path.
    private static func isPictureID(_ id: String) -> Bool { id.count == 32 && id.allSatisfy(\.isHexDigit) }

    /// `read_person_pictures`'s answer: `data` is base64, which `Data` decodes as is.
    private struct Read: Decodable {
        struct Picture: Decodable {
            let id: String
            let data: Data
        }
        let pictures: [Picture]
    }
}
