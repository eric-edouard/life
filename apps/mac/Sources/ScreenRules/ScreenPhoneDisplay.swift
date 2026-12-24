import Foundation

/// Portrait virtual display sizing rules for "Phone screen" on Mac: clamped to safe HiDPI bounds with even dimensions.
public enum ScreenPhoneDisplay {
    public static let minWidth = 360
    public static let maxWidth = 720
    public static let minHeight = 640
    public static let maxHeight = 1440
    public static let hiDPIScale = 2
    /// Logical PPI used to derive physical size in millimeters so macOS selects crisp HiDPI scaling.
    public static let logicalPPI = 132.0

    public struct Spec: Codable, Equatable, Sendable {
        public let width: Int
        public let height: Int

        public init(width: Int, height: Int) {
            self.width = width
            self.height = height
        }

        public var pixelWidth: Int { width * ScreenPhoneDisplay.hiDPIScale }
        public var pixelHeight: Int { height * ScreenPhoneDisplay.hiDPIScale }

        public var widthMillimeters: Double { Double(width) * 25.4 / ScreenPhoneDisplay.logicalPPI }
        public var heightMillimeters: Double { Double(height) * 25.4 / ScreenPhoneDisplay.logicalPPI }
    }

    /// Clamps any requested phone dimensions into a portrait, even-dimensioned spec within safe bounds, preserving aspect
    /// ratio as closely as possible.
    public static func clamp(width: Int, height: Int) -> Spec {
        let rawW = max(1, min(width, height))
        let rawH = max(1, max(width, height))
        var w = Double(rawW)
        var h = Double(rawH)

        // Scale up if smaller than minimums, preserving aspect ratio.
        let minScale = max(Double(minWidth) / w, Double(minHeight) / h, 1.0)
        w *= minScale
        h *= minScale

        // Scale down if larger than maximums, preserving aspect ratio.
        let maxScale = min(Double(maxWidth) / w, Double(maxHeight) / h, 1.0)
        w *= maxScale
        h *= maxScale

        func evenClamped(_ value: Double, min lo: Int, max hi: Int) -> Int {
            let clamped = Swift.min(Swift.max(Int(value.rounded()), lo), hi)
            let even = clamped / 2 * 2
            return Swift.max(lo, even)
        }
        return Spec(
            width: evenClamped(w, min: minWidth, max: maxWidth),
            height: evenClamped(h, min: minHeight, max: maxHeight))
    }
}
