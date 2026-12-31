import AVFoundation
import CoreMedia
import LifeTransport

/// The computer's pictures, drawn as they come: HEVC decoded and shown at once by the system's own layer.
final class ComputerScreenPicture {
    let layer = AVSampleBufferDisplayLayer()
    private var format: CMVideoFormatDescription?
    private var order = ComputerScreen.PictureOrder()

    init() { layer.videoGravity = .resizeAspect }

    /// False when it needs a whole picture, said once: those between are dropped until it comes.
    func draw(_ heard: ComputerScreen.Heard) -> Bool {
        switch heard {
        case .screen:
            // Another display, or another size: nothing of the last one stays.
            layer.sampleBufferRenderer.flush(removingDisplayedImage: true, completionHandler: nil)
            (format, order) = (nil, .init())
            return true
        case .format(let sets):
            format = try? CMVideoFormatDescription(hevcParameterSets: sets)
            return true
        case .picture(let picture):
            let renderer = layer.sampleBufferRenderer
            let isBroken = renderer.status == .failed || renderer.requiresFlushToResumeDecoding
            if isBroken { renderer.flush() }
            switch order.step(isKey: picture.isKey, wasFlushed: isBroken) {
            case .skip: return true
            case .askWhole: return false
            case .draw:
                guard let sample = sample(of: picture) else {
                    order.lost()
                    return false
                }
                renderer.enqueue(sample)
                return true
            }
        case .opened, .fillsCard, .outOfReach, .clipboard, .notice, .ended: return true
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
