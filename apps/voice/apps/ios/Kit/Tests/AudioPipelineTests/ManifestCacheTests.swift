import Foundation
import Testing
import Timeline
@testable import AudioPipeline

struct ManifestCacheTests {
    @Test func manifestEvictionReloadsEverySidecarWithoutKeepingAnUnboundedCache() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "manifest-window-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let output = DerivedAudioDirectory(url: root)
        let count = DerivedAudioDirectory.maxCachedSegments + 1
        for device in 0...DerivedAudioDirectory.maxCachedDevices {
            let id = "synthetic-\(device)"
            try FileManager.default.createDirectory(at: output.directory(id), withIntermediateDirectories: true)
            for index in 0..<count {
                let at = CaptureInstant(millis: Int64(index) * 1000)
                try output.write(
                    PlaybackSegment(
                        deviceID: id, file: "\(index).m4a", pages: UInt64(index)...UInt64(index),
                        interval: at..<at.advanced(by: 1000), decodeGaps: [], windows: []))
            }
            #expect(try output.manifest(deviceID: id).segments.count == count)
            #expect(DerivedAudioDirectory.cachedManifestSizes.count <= DerivedAudioDirectory.maxCachedDevices)
            #expect(
                DerivedAudioDirectory.cachedManifestSizes.allSatisfy { $0 <= DerivedAudioDirectory.maxCachedSegments })
        }
        // Both an evicted device and an incomplete cached device return the full source, including the oldest sidecar.
        for id in ["synthetic-0", "synthetic-\(DerivedAudioDirectory.maxCachedDevices)"] {
            let read = try output.manifest(deviceID: id)
            #expect(read.segments.count == count && read.segments.first?.pages == 0...0)
        }
    }
}
