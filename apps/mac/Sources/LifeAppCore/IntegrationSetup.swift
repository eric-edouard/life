import Foundation
import LifeAppWire

extension Integration {
    var sourceName: String? { id.hasPrefix("source:") ? String(id.dropFirst("source:".count)) : nil }
}
