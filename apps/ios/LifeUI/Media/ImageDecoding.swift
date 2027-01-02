import CoreImage
import ImageIO
import UIKit

/// Shared rendering resources; work runs off the main actor and at the requested display size.
nonisolated public enum ImageDecoding {
    private static let context = CIContext()

    @concurrent nonisolated public static func image(_ data: Data, maxPixels: Int) async -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return thumbnail(of: source, maxPixels: maxPixels)
    }

    /// A file's picture, read from disk without loading it whole.
    @concurrent nonisolated public static func image(at url: URL, maxPixels: Int) async -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return thumbnail(of: source, maxPixels: maxPixels)
    }

    /// The same, synchronously: for a tile built where an `async` read can't be awaited (still decoded at tile size).
    nonisolated public static func imageNow(at url: URL, maxPixels: Int) -> UIImage? {
        CGImageSourceCreateWithURL(url as CFURL, nil).flatMap { thumbnail(of: $0, maxPixels: maxPixels) }
    }

    private static func thumbnail(of source: CGImageSource, maxPixels: Int) -> UIImage? {
        guard
            let image = CGImageSourceCreateThumbnailAtIndex(
                source, 0,
                [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: maxPixels,
                    kCGImageSourceShouldCacheImmediately: true,
                ] as CFDictionary)
        else { return nil }
        return UIImage(cgImage: image)
    }

    @concurrent nonisolated static func qr(_ text: String) async -> CGImage? {
        guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(text.utf8), forKey: "inputMessage")
        guard let output = filter.outputImage?.transformed(by: .init(scaleX: 8, y: 8)) else { return nil }
        return context.createCGImage(output, from: output.extent)
    }
}
