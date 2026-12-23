import LifeTransport
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

/// An image from its bytes, its frames played by ImageIO when it has several (GIF, APNG, WebP) and `plays`; its first
/// frame otherwise.
struct AnimatedImage: View {
    let data: Data
    /// Its first frame, decoded already.
    let still: UIImage
    let plays: Bool
    @State private var frame: CGImage?

    var body: some View {
        Group {
            if let frame {
                Image(decorative: frame, scale: 1).resizable().scaledToFit()
            } else {
                Image(uiImage: still).resizable().scaledToFit()
            }
        }
        .task(id: plays) { await playFrames() }
    }

    private func playFrames() async {
        guard plays else { frame = nil; return }
        let run = FrameRun()
        CGAnimateImageDataWithBlock(data as CFData, nil) { _, image, stop in
            if run.isStopped { return stop.pointee = true }
            frame = image
        }
        while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
        run.isStopped = true

    }

}
