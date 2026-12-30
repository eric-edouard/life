import AVKit
import AudioPipeline
import LifeUI
import SwiftUI

/// The film of a guide: its pictures one after the other, in the page and then in iOS's floating window over the app
/// he is sent to. The window needs the app's audio session, taken without stopping his music, and let go with it.
@MainActor final class FloatingGuide: NSObject {
    static let stepTime: Duration = .seconds(3)
    let layer = AVSampleBufferDisplayLayer()
    private var controller: AVPictureInPictureController?
    private var lease: AudioSessionOwner.Lease?
    private var pictures: [CGImage] = []
    private var step = 0

    /// New pictures (light, dark, larger text): the step stays.
    func show(_ pictures: [CGImage]) {
        self.pictures = pictures
        draw()
    }

    /// Plays round and round until its task ends.
    func play() async {
        while !Task.isCancelled {
            do { try await Task.sleep(for: Self.stepTime) } catch { return }
            guard !pictures.isEmpty else { continue }
            step = (step + 1) % pictures.count
            draw()
        }
    }

    /// Whether the film now floats. False where iOS can't or won't, within two seconds: the guide works without it.
    func float() async -> Bool {
        guard AVPictureInPictureController.isPictureInPictureSupported() else { return false }
        do {
            lease = try AudioSessionOwner.shared.take(.silentFilm) { [weak self] in self?.end() }
        } catch { return false }
        let controller = AVPictureInPictureController(
            contentSource: .init(sampleBufferDisplayLayer: layer, playbackDelegate: self))
        controller.delegate = self
        controller.requiresLinearPlayback = true
        self.controller = controller
        step = 0
        draw()
        if await holds({ controller.isPictureInPicturePossible }) {
            controller.startPictureInPicture()
            if await holds({ controller.isPictureInPictureActive }) { return true }
        }
        end()
        return false
    }

    func end() {
        controller?.stopPictureInPicture()
        controller = nil
        if let lease { AudioSessionOwner.shared.release(lease) }
        lease = nil
    }

    private func holds(_ isTrue: () -> Bool) async -> Bool {
        for _ in 0..<10 {
            if isTrue() { return true }
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return false }
        }
        return isTrue()
    }

    private func draw() {
        guard pictures.indices.contains(step) else { return }
        let renderer = layer.sampleBufferRenderer
        if renderer.status == .failed { renderer.flush() }
        // A picture that can't be drawn leaves the one before.
        do { if let frame = try Self.frame(of: pictures[step]) { renderer.enqueue(frame) } } catch { return }
    }

    /// A picture as a frame of film, shown at once.
    private static func frame(of picture: CGImage) throws -> CMSampleBuffer? {
        var buffer: CVPixelBuffer?
        CVPixelBufferCreate(
            nil, picture.width, picture.height, kCVPixelFormatType_32BGRA,
            [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer)
        guard let buffer else { return nil }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        CGContext(
            data: CVPixelBufferGetBaseAddress(buffer), width: picture.width, height: picture.height,
            bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        )?.draw(picture, in: CGRect(x: 0, y: 0, width: picture.width, height: picture.height))
        let frame = try CMSampleBuffer(
            imageBuffer: buffer, formatDescription: CMVideoFormatDescription(imageBuffer: buffer),
            sampleTiming: CMSampleTimingInfo(
                duration: .invalid, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
                decodeTimeStamp: .invalid))
        frame.sampleAttachments[0][.displayImmediately] = true
        return frame
    }
}

extension FloatingGuide: @preconcurrency AVPictureInPictureControllerDelegate {
    /// He closed the window, or came back.
    func pictureInPictureControllerDidStopPictureInPicture(_ controller: AVPictureInPictureController) {
        if controller === self.controller { end() }
    }
}

/// The film has no beginning, end or pause.
extension FloatingGuide: @preconcurrency AVPictureInPictureSampleBufferPlaybackDelegate {
    func pictureInPictureController(_ controller: AVPictureInPictureController, setPlaying playing: Bool) {}
    func pictureInPictureControllerTimeRangeForPlayback(_ controller: AVPictureInPictureController) -> CMTimeRange {
        CMTimeRange(start: .negativeInfinity, duration: .positiveInfinity)
    }
    func pictureInPictureControllerIsPlaybackPaused(_ controller: AVPictureInPictureController) -> Bool { false }
    func pictureInPictureController(
        _ controller: AVPictureInPictureController, didTransitionToRenderSize newRenderSize: CMVideoDimensions
    ) {}
    func pictureInPictureController(
        _ controller: AVPictureInPictureController, skipByInterval skipInterval: CMTime,
        completion completionHandler: @escaping () -> Void
    ) { completionHandler() }
}

/// The film in the page.
struct LoginGuideFilm: View {
    let source: LoginSource
    let guide: FloatingGuide
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale

    var body: some View {
        FilmLayer(layer: guide.layer)
            .aspectRatio(LoginGuidePicture.size, contentMode: .fit)
            .clipShape(.rect(cornerRadius: Metrics.Radius.pill))
            .accessibilityElement()
            .accessibilityLabel(
                source.steps.enumerated().map { "\($0.offset + 1). \($0.element.words)" }.joined(separator: ". ")
            )
            .onChange(of: scheme, initial: true) { guide.show(pictures) }
            .task { await guide.play() }
    }

    private var pictures: [CGImage] {
        let steps = source.steps
        return steps.enumerated().compactMap { index, step in
            let renderer = ImageRenderer(
                content: LoginGuidePicture(step: step, index: index, count: steps.count).environment(
                    \.colorScheme, scheme))
            renderer.scale = scale
            return renderer.cgImage
        }
    }
}

private struct FilmLayer: UIViewRepresentable {
    let layer: AVSampleBufferDisplayLayer

    final class Host: UIView {
        override func layoutSubviews() {
            super.layoutSubviews()
            layer.sublayers?.forEach { $0.frame = bounds }
        }
    }

    func makeUIView(context: Context) -> Host {
        let host = Host()
        host.layer.addSublayer(layer)
        return host
    }

    func updateUIView(_ view: Host, context: Context) {}
}
