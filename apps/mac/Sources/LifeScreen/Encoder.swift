import CoreMedia
import Foundation
import VideoToolbox

/// Pictures to HEVC, in hardware, never ahead of or behind the one asked for.
@MainActor final class Encoder {
    struct Picture: Sendable {
        let isKey: Bool
        /// HEVC's parameter sets, on a whole picture.
        let sets: [Data]
        let data: Data
    }

    var taken: (Picture) -> Void = { _ in /* Set before the first picture. */ }
    /// Given up to keep to the bit rate: normal on a slow link, and the next picture does not lean on it.
    var dropped: () -> Void = { /* Set before the first picture. */  }
    var failed: () -> Void = { /* Set before the first picture. */  }
    private var session: VTCompressionSession?
    /// The newest `fit`: what an older session still hands over is of another size.
    private var turn = 0
    private var bitsPerSecond = 0

    /// A new session at this size: its next picture is whole.
    func fit(width: Int, height: Int) {
        if let session { VTCompressionSessionInvalidate(session) }
        (session, bitsPerSecond) = (nil, 0)
        turn += 1
        let hardware = [kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true] as CFDictionary
        VTCompressionSessionCreate(
            allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_HEVC,
            encoderSpecification: hardware, imageBufferAttributes: nil, compressedDataAllocator: nil,
            outputCallback: nil, refcon: nil, compressionSessionOut: &session)
        for (key, value) in [
            (kVTCompressionPropertyKey_RealTime, kCFBooleanTrue as CFTypeRef),
            (kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse),
            (kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_HEVC_Main_AutoLevel),
            (kVTCompressionPropertyKey_ExpectedFrameRate, 30 as CFNumber),
            // No picture is ever lost on the way, so whole ones come only when asked for.
            (kVTCompressionPropertyKey_MaxKeyFrameInterval, Int32.max as CFNumber),
        ] { set(key, value) }
    }

    func encode(_ picture: CVPixelBuffer, isWhole: Bool, bitsPerSecond wanted: Int) {
        guard let session else {
            failed()
            return
        }
        if abs(wanted - bitsPerSecond) * 10 > bitsPerSecond {
            bitsPerSecond = wanted
            set(kVTCompressionPropertyKey_AverageBitRate, wanted as CFNumber)
            set(kVTCompressionPropertyKey_DataRateLimits, [wanted / 8, 1] as CFArray)
        }
        let mine = turn
        let status = VTCompressionSessionEncodeFrame(
            session, imageBuffer: picture, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
            duration: .invalid, frameProperties: [kVTEncodeFrameOptionKey_ForceKeyFrame: isWhole] as CFDictionary,
            infoFlagsOut: nil
        ) { [weak self] status, _, sample in
            // VideoToolbox says a drop as a success with no picture.
            let isDropped = status == noErr && sample == nil
            let made = status == noErr ? sample.flatMap(Self.picture(of:)) : nil
            DispatchQueue.main.async {
                guard let self, mine == self.turn else { return }
                if let made { self.taken(made) } else if isDropped { self.dropped() } else { self.failed() }
            }
        }
        if status != noErr { failed() }
    }

    private func set(_ key: CFString, _ value: CFTypeRef?) {
        guard let session else { return }
        VTSessionSetProperty(session, key: key, value: value)
    }

    nonisolated private static func picture(of sample: CMSampleBuffer) -> Picture? {
        guard let block = sample.dataBuffer, let data = try? block.dataBytes() else { return nil }
        let isKey = sample.sampleAttachments.first?[.notSync] as? Bool != true
        guard isKey else { return Picture(isKey: false, sets: [], data: data) }
        guard let format = sample.formatDescription else { return nil }
        return Picture(isKey: true, sets: format.parameterSets.map { Data($0) }, data: data)
    }
}
