import CoreMedia
import Foundation
import ScreenRules
import VideoToolbox

/// Pictures to HEVC, in hardware, never ahead of or behind the one asked for.
@MainActor final class Encoder {
    struct Picture: Sendable {
        let isKey: Bool
        /// HEVC's parameter sets, on a whole picture.
        let sets: [Data]
        let data: Data
    }

    private enum Outcome: Sendable {
        case taken(Picture)
        case dropped, failed
    }

    var taken: (Picture) -> Void = { _ in /* Set before the first picture. */ }
    /// Given up to keep to the bit rate: normal on a slow link, and the next picture does not lean on it.
    var dropped: () -> Void = { /* Set before the first picture. */  }
    var failed: () -> Void = { /* Set before the first picture. */  }
    private var session: VTCompressionSession?
    /// The newest `fit`: what an older session still hands over is of another size.
    private var turn = 0
    private var bitsPerSecond = 0
    private var picturesASecond = 0
    private var size = (width: 0, height: 0)
    /// VideoToolbox answers on its own thread: its outcomes are handled here in the order they came.
    private let (outcomes, ended) = AsyncStream.makeStream(of: (turn: Int, outcome: Outcome).self)

    init() {
        Task { [weak self, outcomes] in
            for await (turn, outcome) in outcomes { self?.handle(outcome, of: turn) }
        }
    }

    private func handle(_ outcome: Outcome, of itsTurn: Int) {
        guard itsTurn == turn else { return }
        switch outcome {
        case .taken(let picture): taken(picture)
        case .dropped: dropped()
        case .failed: failed()
        }
    }

    /// A new session at this size: its next picture is whole.
    func fit(width: Int, height: Int) {
        if let session { VTCompressionSessionInvalidate(session) }
        (session, bitsPerSecond, picturesASecond, size) = (nil, 0, 0, (width, height))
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
            // No picture is ever lost on the way, so whole ones come only when asked for.
            (kVTCompressionPropertyKey_MaxKeyFrameInterval, Int32.max as CFNumber),
        ] { set(key, value) }
    }

    /// A picture of another size than the last starts a session of its own, so it is whole.
    func encode(_ picture: CVPixelBuffer, isWhole: Bool, bitsPerSecond wanted: Int, picturesASecond pace: Int) {
        let (width, height) = (CVPixelBufferGetWidth(picture), CVPixelBufferGetHeight(picture))
        if size != (width, height) { fit(width: width, height: height) }
        guard let session else {
            failed()
            return
        }
        if pace != picturesASecond {
            picturesASecond = pace
            set(kVTCompressionPropertyKey_ExpectedFrameRate, pace as CFNumber)
        }
        if PictureFlow.isWorthSetting(wanted, over: bitsPerSecond) {
            bitsPerSecond = wanted
            set(kVTCompressionPropertyKey_AverageBitRate, wanted as CFNumber)
            set(kVTCompressionPropertyKey_DataRateLimits, [wanted / 8, 1] as CFArray)
        }
        let mine = turn
        let status = VTCompressionSessionEncodeFrame(
            session, imageBuffer: picture, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
            duration: .invalid, frameProperties: [kVTEncodeFrameOptionKey_ForceKeyFrame: isWhole] as CFDictionary,
            infoFlagsOut: nil
        ) { [ended] status, _, sample in
            // VideoToolbox says a drop as a success with no picture.
            let isDropped = status == noErr && sample == nil
            let made = status == noErr ? sample.flatMap(Self.picture(of:)) : nil
            ended.yield((mine, made.map(Outcome.taken) ?? (isDropped ? .dropped : .failed)))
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
