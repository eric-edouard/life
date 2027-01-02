import LifeTransport
import Foundation
import ImageIO
import LifeWire
import Observation
import Synchronization

/// The pictures people, organizations and group chats show (`read_people_and_organization_pictures`), on disk by id in the app group's caches, where
/// they have always been kept. An id names one picture's bytes, so a kept file is never stale
/// and is kept until another Life is paired (`clear`; the system may clear caches too, a picture then comes again). Only
/// the app fetches (`api`). Group chats' pictures are kept as people's are (the owner's ruling of 23 Dec 2026).
/// With no `directory`, pictures are held in memory only.
@MainActor @Observable
public final class PictureCache {
    /// The pictures on hand, by id. At most `capacity`: the least recently wanted goes first.
    public private(set) var shown: [String: Data] = [:]
    /// Each picture on hand decoded, off the main actor, by id: what a disc draws. None for bytes that aren't an image.
    public private(set) var images: [String: CGImage] = [:]

    @ObservationIgnored private let directory: URL?
    @ObservationIgnored private let api: (any PeoplePicturesLifeAPI)?
    @ObservationIgnored private let capacity: Int
    @ObservationIgnored private let fence = WriteFence()
    /// When each shown picture was last wanted (a tick of `wants`): the smallest goes first.
    @ObservationIgnored private var wantedAt: [String: Int] = [:]
    @ObservationIgnored private var wants = 0
    /// Ids asked of Life since launch, oldest first, so a picture Life does not have is asked once, not on every read.
    @ObservationIgnored private var asked: [String] = []
    @ObservationIgnored private var askedSet: Set<String> = []
    /// While temporary reveal or a hidden view is active, or for any hidden picture ID, pictures stay in memory only
    /// and are never written to disk.
    @ObservationIgnored public var suppressesDiskWrite: (String) -> Bool = { _ in false }

    /// At most this many ids in one call (`MAX_IDS`, `host/http/tools/memory-read-tools.ts`).
    static let batch = 64
    /// Pictures held in memory: a screen draws a few dozen faces, so this keeps many screens' worth (several MB of
    /// small JPEGs). One let go is read again from disk, or asked of Life again when it has no file, on its next want.
    public static let shownCapacity = 512
    /// Ids remembered as asked: one per face a pairing's reads named. Past this, the oldest is forgotten and costs at
    /// most one more call if it is wanted again; well above what a pairing's reads name, so in use it never is.
    static let askedCapacity = 4096

    public init(directory: URL?, api: (any PeoplePicturesLifeAPI)? = nil, capacity: Int = PictureCache.shownCapacity) {
        self.directory = directory
        self.api = api
        self.capacity = capacity
    }

    /// Puts the pictures `ids` name on hand: from disk, else from Life, in as few calls as the batch allows. A call that
    /// fails leaves its ids to the next want. Once `isCurrent` is false (the pairing it was asked under was replaced), it
    /// asks nothing more and leaves what is asked alone.
    public func want(_ ids: some Sequence<String>, while isCurrent: () -> Bool = { true }) async {
        var diskCandidates: [(id: String, file: URL)] = []
        var missing: [String] = []
        for id in Set(ids) where Party.Picture.isID(id) {
            if shown[id] != nil {
                touch(id)
            } else if askedSet.contains(id) {
                continue
            } else if let file = file(id) {
                diskCandidates.append((id, file))
            } else {
                missing.append(id)
            }
        }
        if !diskCandidates.isEmpty {
            let epoch = fence.epoch
            let loaded = await Self.readDisk(diskCandidates)
            guard fence.epoch == epoch else { return }
            show(loaded.compactMap { $0.picture })
            missing += loaded.filter { $0.picture == nil && !askedSet.contains($0.id) }.map { $0.id }
        }
        guard let api, !missing.isEmpty, isCurrent() else { return }
        remember(asked: missing)
        for start in stride(from: 0, to: missing.count, by: Self.batch) {
            let ids = Array(missing[start..<min(start + Self.batch, missing.count)])
            guard isCurrent() else { return }
            let epoch = fence.epoch
            guard let read = try? await api.readPeopleAndOrganizationPictures(ids)
            else {
                if isCurrent(), fence.epoch == epoch { forget(asked: ids) }
                continue
            }
            let matched = read.pictures.filter { ids.contains($0.id) }
            let pictures = await Self.decoded(matched.map { ($0.id, $0.data) })
            // Another Life was paired meanwhile: nothing of the last one shows or is kept.
            guard fence.epoch == epoch else { return }
            show(pictures)
            if let directory, !matched.isEmpty {
                let writes = matched.compactMap { picture -> (file: URL, data: Data)? in
                    guard !suppressesDiskWrite(picture.id), let file = file(picture.id) else { return nil }
                    return (file, picture.data)
                }
                if !writes.isEmpty {
                    await Self.writeDisk(writes, directory: directory, fence: fence, epoch: epoch)
                }
            }
        }
    }

    /// Another Life is paired: no picture of the last one stays, in memory or on disk, and a read under way keeps none.
    public func clear() {
        (asked, askedSet, wantedAt) = ([], [], [:])
        (shown, images) = ([:], [:])
        fence.clear(directory)
    }

    /// Drops in-memory pictures, fences in-flight fetches/writes, and removes any listed hidden picture files on disk.
    public func dropMemory(removingDiskIDs ids: Set<String> = []) {
        (asked, askedSet, wantedAt) = ([], [], [:])
        (shown, images) = ([:], [:])
        let files = ids.compactMap(file)
        fence.dropFiles(files)
    }

    private func touch(_ id: String) {
        wants += 1
        wantedAt[id] = wants
    }

    /// Holds pictures, all in one change so a screen of faces draws once, letting the least recently wanted go past
    /// `capacity`. One let go is no longer "asked", so its next want reads it again (from disk, else from Life).
    private func show(_ pictures: [Picture]) {
        guard !pictures.isEmpty else { return }
        var (data, decoded) = (shown, images)
        for picture in pictures {
            (data[picture.id], decoded[picture.id]) = (picture.data, picture.image)
            touch(picture.id)
        }
        while data.count > capacity, let oldest = wantedAt.min(by: { $0.value < $1.value })?.key {
            (data[oldest], decoded[oldest], wantedAt[oldest]) = (nil, nil, nil)
            forget(asked: [oldest])
        }
        (shown, images) = (data, decoded)
    }

    private struct Picture: Sendable {
        let id: String
        let data: Data
        let image: CGImage?
    }

    /// Decoded side by side, off the main actor.
    @concurrent nonisolated private static func decoded(_ pictures: [(id: String, data: Data)]) async -> [Picture] {
        await withTaskGroup(of: Picture.self) { group in
            for (id, data) in pictures { group.addTask { Picture(id: id, data: data, image: decoded(data)) } }
            return await group.reduce(into: []) { $0.append($1) }
        }
    }

    /// A picture's bytes as an image, decoded now and off the main actor, upright as its orientation says (as
    /// `UIImage(data:)` draws it); nil when they are no image.
    nonisolated private static func decoded(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
            let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let width = properties[kCGImagePropertyPixelWidth] as? Int,
            let height = properties[kCGImagePropertyPixelHeight] as? Int
        else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: min(512, max(width, height)),
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    @concurrent nonisolated private static func readDisk(
        _ candidates: [(id: String, file: URL)]
    ) async -> [(id: String, picture: Picture?)] {
        await withTaskGroup(of: (id: String, picture: Picture?).self) { group in
            for (id, file) in candidates {
                group.addTask {
                    let data = try? Data(contentsOf: file)
                    return (id, data.map { Picture(id: id, data: $0, image: decoded($0)) })
                }
            }
            return await group.reduce(into: []) { $0.append($1) }
        }
    }

    @concurrent nonisolated private static func writeDisk(
        _ pictures: [(file: URL, data: Data)], directory: URL, fence: WriteFence, epoch: Int
    ) async {
        for (file, data) in pictures {
            fence.write(epoch) {
                #if os(iOS)
                    // Readable on a locked phone once it was unlocked: a notification's face is drawn there.
                    let options: Data.WritingOptions = [
                        .atomic, .completeFileProtectionUntilFirstUserAuthentication,
                    ]
                #else
                    let options = Data.WritingOptions.atomic
                #endif
                do {
                    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                    try data.write(to: file, options: options)
                } catch { /* not kept: asked again next launch */  }
            }
        }
    }

    /// Keeps a write begun before `clear` from landing after it.
    private final class WriteFence: Sendable {
        private let state = Mutex(0)
        var epoch: Int { state.withLock { $0 } }

        func write(_ epoch: Int, _ body: () -> Void) {
            state.withLock { if $0 == epoch { body() } }
        }

        func clear(_ directory: URL?) {
            state.withLock {
                $0 += 1
                if let directory { try? FileManager.default.removeItem(at: directory) }
            }
        }

        func dropFiles(_ files: [URL]) {
            state.withLock {
                $0 += 1
                for file in files { try? FileManager.default.removeItem(at: file) }
            }
        }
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

    private func file(_ id: String) -> URL? { directory.map { Party.Picture.file(id, in: $0) } }
}
