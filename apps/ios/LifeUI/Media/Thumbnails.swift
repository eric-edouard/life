import UIKit

/// The app's one cache of decoded thumbnails (chat bubbles, a draft's tiles, his sent photos), in memory only and
/// bounded: the system empties it under memory pressure, and `dropAll()` empties it on another pairing or a hidden
/// message, so a row scrolled back into view draws its picture at once, never its placeholder again.
@preconcurrency @MainActor public enum Thumbnails {
    /// The long edge a chat's picture is decoded at: Life's thumbs are 780 px.
    nonisolated public static let maxPixels = 780
    /// True while temporary reveal or a hidden detail view is active so hidden thumbnails never enter the shared cache.
    public static var suppressesCaching = false
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()

    /// Keys: a chat file's token, an ask file's `file_…` id, a draft file's `card/index`; none can match another kind's.
    public static func image(_ key: String) -> UIImage? { cache.object(forKey: key as NSString) }

    public static func keep(_ image: UIImage, for key: String) {
        guard !suppressesCaching else { return }
        let pixels = image.size.width * image.scale * image.size.height * image.scale
        cache.setObject(image, forKey: key as NSString, cost: Int(pixels) * 4)
    }

    /// A deleted file's picture.
    public static func drop(_ key: String) { cache.removeObject(forKey: key as NSString) }

    /// Another pairing's, or a photo he hid: nothing is kept decoded.
    public static func dropAll() { cache.removeAllObjects() }
}
