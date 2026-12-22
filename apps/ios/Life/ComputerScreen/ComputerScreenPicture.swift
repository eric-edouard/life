import AVFoundation
import CoreMedia
import LifeTransport

/// The computer's pictures, drawn as they come: HEVC decoded and shown at once by the system's own layer.
final class ComputerScreenPicture {
    let layer = AVSampleBufferDisplayLayer()
    private var format: CMVideoFormatDescription?
    /// What came last could not be drawn: only a whole picture starts it again.
    private var needsWhole = false

    init() { layer.videoGravity = .resizeAspect }

    /// False when it needs a whole picture, said once: those between are dropped until it comes.
    func draw(_ heard: ComputerScreen.Heard) -> Bool {
        switch heard {
        case .screen:
            // Another display, or another size: nothing of the last one stays.
            layer.sampleBufferRenderer.flush(removingDisplayedImage: true, completionHandler: nil)
            (format, needsWhole) = (nil, false)
            return true
        case .format(let sets):
            format = try? CMVideoFormatDescription(hevcParameterSets: sets)
            return true
        case .picture(let picture):
            if needsWhole, !picture.isKey { return true }
            let renderer = layer.sampleBufferRenderer
            if renderer.status == .failed || renderer.requiresFlushToResumeDecoding { renderer.flush() }
            guard renderer.status != .failed || picture.isKey, let sample = sample(of: picture) else {
                needsWhole = true
                return false
            }
            needsWhole = false
            renderer.enqueue(sample)
            return true
        case .opened, .outOfReach, .ended: return true
        }
    }

    private func sample(of picture: ComputerScreen.Picture) -> CMSampleBuffer? {
        guard let format, let block = try? CMBlockBuffer(length: picture.data.count) else { return nil }
        guard (try? picture.data.withUnsafeBytes { try block.replaceDataBytes(with: $0) }) != nil,
            let sample = try? CMSampleBuffer(
                dataBuffer: block, formatDescription: format, numSamples: 1, sampleTimings: [],
                sampleSizes: [picture.data.count])
        else { return nil }
        sample.sampleAttachments[0][.displayImmediately] = true
        if !picture.isKey { sample.sampleAttachments[0][.notSync] = true }
        return sample
    }
}
