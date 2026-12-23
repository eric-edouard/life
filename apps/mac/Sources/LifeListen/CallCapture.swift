import AVFoundation
import CoreAudio
import CoreMedia
import Foundation
import ListenRules
import ScreenCaptureKit

/// One call's sound, from its start to `stop`: what the computer plays from ScreenCaptureKit, the microphone from
/// AVFoundation, mixed and handed over as pages. The screen itself is never read: no picture output is added.
@MainActor final class CallCapture {
    enum Failure: Error { case noDisplay, noMicrophone }

    /// Whether his own side is heard; Life's status says so when it is not.
    private(set) var hasMicrophone = false

    /// He allowed the microphone; off, only the computer's side is heard and no microphone is opened.
    private let usesMicrophone: Bool
    private let page: (Data) -> Void
    private let ended: (any Error) -> Void
    private let encoder: OpusEncoder
    private var mixer: CallMixer
    private var pages: CallPages
    private var stream: SCStream?
    private var microphone: AVCaptureSession?
    private var microphoneID: String?
    private var heard: (computer: ComputerSound, stops: StreamStops)?
    private var voice: MicrophoneSound?

    /// `page` takes each page's frame; `ended`, why the capture stopped by itself.
    init(
        usesMicrophone: Bool, page: @escaping (Data) -> Void, ended: @escaping (any Error) -> Void
    ) throws {
        self.usesMicrophone = usesMicrophone
        self.page = page
        self.ended = ended
        encoder = try OpusEncoder()
        mixer = CallMixer(start: Self.now)
        pages = CallPages(startMs: Int64(Date().timeIntervalSince1970 * 1000))
    }

    private static var now: Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }

    func start() async throws {
        if usesMicrophone { try openMicrophone() }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let display = content.displays.first else { throw Failure.noDisplay }
        let configuration = SCStreamConfiguration()
        configuration.capturesAudio = true
        configuration.excludesCurrentProcessAudio = true
        configuration.sampleRate = CallMixer.sampleRate
        configuration.channelCount = 1
        // A stream always has a picture: the smallest, as rarely as it goes, and nobody is given it.
        (configuration.width, configuration.height) = (2, 2)
        configuration.minimumFrameInterval = CMTime(value: 60, timescale: 1)
        let computer = ComputerSound { [weak self] in self?.add($0, from: .computer, at: $1) }
        let stops = StreamStops { [weak self] error in self?.ended(error) }
        let stream = SCStream(
            filter: SCContentFilter(display: display, excludingWindows: []), configuration: configuration,
            delegate: stops)
        try stream.addStreamOutput(computer, type: .audio, sampleHandlerQueue: .main)
        // SCStream holds neither of them.
        heard = (computer, stops)
        try await stream.startCapture()
        self.stream = stream
    }

    /// Follows the microphone he speaks into: headphones put on or taken off mid-call.
    func followMicrophone() {
        guard usesMicrophone, AVCaptureDevice.default(for: .audio)?.uniqueID != microphoneID else { return }
        microphone?.stopRunning()
        do { try openMicrophone() } catch {
            // Looked for again at the next beat, the computer's side going on.
            if hasMicrophone { FileHandle.standardError.write(Data("life-listen: no microphone: \(error)\n".utf8)) }
            hasMicrophone = false
        }
    }

    /// Ends the capture and hands over what was left.
    func stop() async {
        let stream = stream
        self.stream = nil
        // Already stopped by the system is stopped all the same.
        try? await stream?.stopCapture()
        microphone?.stopRunning()
        microphone = nil
        voice = nil
        heard = nil
        write(mixer.finish())
        write(nil)
        if let last = pages.finish() { page(last) }
    }

    private func openMicrophone() throws {
        microphone = nil
        microphoneID = nil
        guard let device = AVCaptureDevice.default(for: .audio) else { throw Failure.noMicrophone }
        let session = AVCaptureSession()
        guard let input = try? AVCaptureDeviceInput(device: device) else { throw Failure.noMicrophone }
        let output = AVCaptureAudioDataOutput()
        output.audioSettings = [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: CallMixer.sampleRate, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
        guard session.canAddInput(input), session.canAddOutput(output) else { throw Failure.noMicrophone }
        session.addInput(input)
        session.addOutput(output)
        let voice = MicrophoneSound { [weak self, weak session] samples, time in
            // Stamped by the microphone's own clock; the track runs on the computer's.
            let clock = session?.synchronizationClock ?? CMClockGetHostTimeClock()
            let host = CMSyncConvertTime(time, from: clock, to: CMClockGetHostTimeClock())
            self?.add(samples, from: .microphone, at: host)
        }
        output.setSampleBufferDelegate(voice, queue: .main)
        self.voice = voice
        session.startRunning()
        microphone = session
        microphoneID = device.uniqueID
        hasMicrophone = true
    }

    private func add(_ samples: [Float], from side: CallMixer.Side, at time: CMTime) {
        guard time.isNumeric else { return }
        mixer.add(samples, from: side, at: time.seconds)
        write(mixer.take(now: Self.now))
    }

    private func write(_ samples: [Float]?) {
        if samples?.isEmpty == true { return }
        do {
            for packet in try encoder.encode(samples) {
                if let full = pages.add(packet) { page(full) }
            }
        } catch { ended(error) }
    }
}

extension CMSampleBuffer {
    /// Its samples, when it is the mono 32-bit float asked for.
    fileprivate var monoSamples: [Float] {
        (try? withAudioBufferList { list, _ in
            list.first.map { Array(UnsafeBufferPointer<Float>($0)) } ?? []
        }) ?? []
    }
}

/// What the computer plays, which ScreenCaptureKit hands over on the main queue.
@MainActor private final class ComputerSound: NSObject, SCStreamOutput {
    private let heard: ([Float], CMTime) -> Void

    init(_ heard: @escaping ([Float], CMTime) -> Void) { self.heard = heard }

    func stream(_: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        if type == .audio { heard(sample.monoSamples, sample.presentationTimeStamp) }
    }
}

/// The microphone, which AVFoundation hands over on the main queue.
@MainActor private final class MicrophoneSound: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    private let heard: ([Float], CMTime) -> Void

    init(_ heard: @escaping ([Float], CMTime) -> Void) { self.heard = heard }

    func captureOutput(_: AVCaptureOutput, didOutput sample: CMSampleBuffer, from _: AVCaptureConnection) {
        heard(sample.monoSamples, sample.presentationTimeStamp)
    }
}

/// The stream's own end, told on any queue.
private final class StreamStops: NSObject, SCStreamDelegate {
    private let stopped: @MainActor @Sendable (any Error) -> Void

    init(_ stopped: @escaping @MainActor @Sendable (any Error) -> Void) { self.stopped = stopped }

    func stream(_: SCStream, didStopWithError error: any Error) {
        Task { @MainActor [stopped] in stopped(error) }
    }
}
