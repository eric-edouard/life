import Foundation

/// Protocol generations describe breaking changes. TestFlight builds move independently.
public struct PhoneCompatibility: Sendable, Equatable {
    public enum Advice: Sendable, Equatable {
        case updateComputer, updatePhone, newerBuild(String)
    }

    public let advice: Advice?
    public let isKnown: Bool
    public let pilotBuild: String?

    public init(
        range: String?, pilot: String?, installed: String?, supported: ClosedRange<Int> = 1...1
    ) {
        let bounds = range?.wholeMatch(of: /([1-9][0-9]{0,8})-([1-9][0-9]{0,8})/)
        let build = /[0-9]{8}\.([01][0-9]|2[0-3])[0-5][0-9]/
        pilotBuild = pilot.flatMap { $0.wholeMatch(of: build) != nil ? $0 : nil }
        guard let bounds, let first = Int(bounds.1), let last = Int(bounds.2), first <= last else {
            isKnown = false
            advice = nil
            return
        }
        isKnown = true
        if first > supported.upperBound {
            advice = .updatePhone
        } else if last < supported.lowerBound {
            advice = .updateComputer
        } else if let pilotBuild, let installed, installed.wholeMatch(of: build) != nil,
            installed.compare(pilotBuild, options: .numeric) == .orderedAscending
        {
            advice = .newerBuild(pilotBuild)
        } else {
            advice = nil
        }
    }
}
