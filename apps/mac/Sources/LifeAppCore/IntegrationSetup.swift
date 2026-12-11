import Foundation
import LifeAppWire
import LifeWire

extension Integration {
    var sourceName: String? { id.hasPrefix("source:") ? String(id.dropFirst("source:".count)) : nil }
}
