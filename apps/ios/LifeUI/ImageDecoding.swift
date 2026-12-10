import CoreImage
import ImageIO
import UIKit

/// Shared rendering resources; work runs off the main actor and at the requested display size.
nonisolated public enum ImageDecoding {
    private static let context = CIContext()

    @concurrent nonisolated public static func image(_ data: Data, maxPixels: Int) async -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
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
