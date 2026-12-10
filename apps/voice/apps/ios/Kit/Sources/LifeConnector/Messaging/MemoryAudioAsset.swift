import AVFoundation

/// A chat note's sound played from memory (S1): an `AVURLAsset` on the `life-memory` scheme whose resource loader serves
/// its bytes, any range asked, from `data`, so nothing of it reaches the phone's disk. Its bytes go with its player item.
// A subclass of a Sendable SDK class restates it unchecked; this one adds only an immutable, Sendable loader.
public final class MemoryAudioAsset: AVURLAsset, @unchecked Sendable {
    private let loader: MemoryLoader

    /// `type` is the bytes' file type: `form=playable` gives an AAC m4a.
    public init(_ data: Data, type: AVFileType = .m4a) {
        loader = MemoryLoader(data: data, type: type.rawValue)
        // The scheme is never fetched: an unknown one sends every read to the loader.
        super.init(
            url: URL(string: "life-memory://note") ?? URL(filePath: "/"),
            options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        resourceLoader.setDelegate(loader, queue: MemoryLoader.queue)
    }
}

/// Answers the asset's reads: its type and length first, then each byte range from memory.
private final class MemoryLoader: NSObject, AVAssetResourceLoaderDelegate, Sendable {
    static let queue = DispatchQueue(label: "life.memory-audio")
    let data: Data
    let type: String

    init(data: Data, type: String) {
        (self.data, self.type) = (data, type)
    }

    func resourceLoader(
        _ resourceLoader: AVAssetResourceLoader,
        shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest
    ) -> Bool {
        if let info = request.contentInformationRequest {
            info.contentType = type
            info.contentLength = Int64(data.count)
            info.isByteRangeAccessSupported = true
        }
        if let asked = request.dataRequest {
            let from = min(Int(asked.currentOffset), data.count)
            let to =
                asked.requestsAllDataToEndOfResource
                ? data.count : min(Int(asked.requestedOffset) + asked.requestedLength, data.count)
            if from < to { asked.respond(with: data.subdata(in: data.startIndex + from..<data.startIndex + to)) }
        }
        request.finishLoading()
        return true
    }
}
