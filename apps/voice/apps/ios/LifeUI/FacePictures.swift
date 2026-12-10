import CoreGraphics
import SwiftUI

extension EnvironmentValues {
    /// Decoded pictures supplied by the feature's cache; drawing a face never fetches or owns another cache.
    @Entry public var facePictures: [String: CGImage] = [:]
}
