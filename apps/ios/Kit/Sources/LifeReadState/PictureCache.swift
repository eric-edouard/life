import LifeTransport
import Foundation
import ImageIO
import LifeWire
import Observation

/// The pictures people and organizations show (`read_person_pictures`), on disk by id in the app group's caches.
/// In memory at most `shownCapacity`; on disk at most `diskFileCapacity` files and `diskByteCapacity` bytes, oldest first.
/// With no `directory`, pictures are held in memory only: a group chat's own picture never reaches the phone's disk (S1).
@MainActor @Observable
public final class PictureCache {
    public private(set) var shown: [String: Data] = [:]
    public private(set) var images: [String: CGImage] = [:]

    @ObservationIgnored private let directory: URL?
    @ObservationIgnored private let api: (any LifeAPI)?
    @ObservationIgnored private let capacity: Int
    @ObservationIgnored private var wantedAt: [String: Int] = [:]
    @ObservationIgnored private var wants = 0
    @ObservationIgnored private var asked: [String] = []
    @ObservationIgnored private var askedSet: Set<String> = []

    static let batch = 64
    public static let shownCapacity = 256
    static let askedCapacity = 4096
    public static let diskFileCapacity = 2_048
    public static let diskByteCapacity = 32 * 1024 * 1024

    @ObservationIgnored private let diskMaxFiles: Int
    @ObservationIgnored private let diskMaxBytes: Int
    @ObservationIgnored private var diskOrder: [String] = []
    @ObservationIgnored private var diskBytes = 0
    @ObservationIgnored private var diskSizes: [String: Int] = [:]

    public init(
        directory: URL?, api: (any LifeAPI)? = nil, capacity: Int = PictureCache.shownCapacity,
        diskMaxFiles: Int = PictureCache.diskFileCapacity, diskMaxBytes: Int = PictureCache.diskByteCapacity
    ) {
        (self.directory, self.api, self.capacity, self.diskMaxFiles, self.diskMaxBytes) =
            (directory, api, capacity, diskMaxFiles, diskMaxBytes)
    }

    public func want(_ ids: some Sequence<String>, while isCurrent: () -> Bool = { true }) async {
        var missing: [String] = []
        for id in Set(ids) where Self.isPictureID(id) {
            if shown[id] != nil {
                touch(id)
            } else if askedSet.contains(id) {
                continue
            } else if let file = file(id), let data = try? Data(contentsOf: file) {
                noteOnDisk(id: id, bytes: data.count)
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
            guard let read = try? await api.readPersonPictures(ids)
            else {
                if isCurrent() { forget(asked: ids) }
                continue
            }
            if let directory {
                try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            }
            for picture in read.pictures where ids.contains(picture.id) {
                if let file = file(picture.id) {
                    try? picture.data.write(to: file, options: .atomic)
                    noteOnDisk(id: picture.id, bytes: picture.data.count)
                }
                await show(picture.data, as: picture.id)
            }
        }
    }

    public func forgetAsked() { (asked, askedSet) = ([], []) }

    private func touch(_ id: String) {
        wants += 1
        wantedAt[id] = wants
    }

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

    @concurrent nonisolated private static func decoded(_ data: Data) async -> CGImage? {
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

    private func noteOnDisk(id: String, bytes: Int) {
        guard directory != nil else { return }
        if let prior = diskSizes[id] {
            diskBytes -= prior
            diskOrder.removeAll(where: { $0 == id })
        }
        diskSizes[id] = bytes
        diskBytes += bytes
        diskOrder.append(id)
        enforceDiskBounds()
    }

    private func enforceDiskBounds() {
        guard directory != nil else { return }
        while diskOrder.count > diskMaxFiles || diskBytes > diskMaxBytes, let oldest = diskOrder.first {
            diskOrder.removeFirst()
            if let bytes = diskSizes.removeValue(forKey: oldest) { diskBytes -= bytes }
            if let path = file(oldest) { try? FileManager.default.removeItem(at: path) }
        }
    }

    private static func isPictureID(_ id: String) -> Bool { id.count == 32 && id.allSatisfy(\.isHexDigit) }

}