import Foundation

/// Protocol generations describe breaking changes. TestFlight builds move independently.
public struct PhoneVersionFit: Sendable, Equatable {
    public enum Advice: Sendable, Equatable {
        case updateComputer, updatePhone, newerBuild(String)
    }

    public let advice: Advice?
    public let isKnown: Bool
    public let pilotBuild: String?
    public let hostRange: ClosedRange<Int>?
    public let supportedRange: ClosedRange<Int>

    public static func parseRange(_ raw: String?) -> ClosedRange<Int>? {
        guard let bounds = raw?.wholeMatch(of: /([1-9][0-9]{0,8})-([1-9][0-9]{0,8})/),
            let first = Int(bounds.1), let last = Int(bounds.2), first <= last
        else { return nil }
        return first...last
    }

    public init(
        range: String?, pilot: String?, installed: String?, supported: ClosedRange<Int> = 1...1
    ) {
        let build = /[0-9]{8}\.([01][0-9]|2[0-3])[0-5][0-9]/
        pilotBuild = pilot.flatMap { $0.wholeMatch(of: build) != nil ? $0 : nil }
        supportedRange = supported
        guard let parsed = Self.parseRange(range) else {
            hostRange = nil
            isKnown = false
            advice = nil
            return
        }
        hostRange = parsed
        isKnown = true
        if parsed.lowerBound > supported.upperBound {
            advice = .updatePhone
        } else if parsed.upperBound < supported.lowerBound {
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

/// Safe two-device update ordering using authenticated protocol ranges (never disconnecting the controlling phone).
public enum UpdateCoordination: Sendable, Equatable {
    case upToDate
    case checking
    case computerOnly
    case phoneOnly
    case computerFirst(thenPhone: Bool, reconnectNote: Bool)
    case phoneFirst

    public static func resolve(
        phone: PhoneVersionFit?,
        hostStatus: HostUpdate?,
        hasComputerUpdate: Bool
    ) -> Self {
        let hasPhoneUpdate: Bool
        switch phone?.advice {
        case .updatePhone, .newerBuild: hasPhoneUpdate = true
        default: hasPhoneUpdate = false
        }

        // Running host already incompatible: protocol compatibility takes precedence.
        if phone?.advice == .updateComputer {
            return hasPhoneUpdate ? .computerFirst(thenPhone: true, reconnectNote: false) : .computerOnly
        }
        if phone?.advice == .updatePhone {
            return hasComputerUpdate ? .phoneFirst : .phoneOnly
        }

        if hasComputerUpdate && hasPhoneUpdate {
            guard let supported = phone?.supportedRange,
                let targetRange = PhoneVersionFit.parseRange(hostStatus?.targetProtocolRange)
            else {
                // Unknown target protocol range: fall back safely to computer first.
                return .computerFirst(thenPhone: true, reconnectNote: false)
            }
            if targetRange.lowerBound > supported.upperBound {
                // Target computer requires a newer phone. Only update iPhone first when authenticated
                // targetPhoneProtocolRange overlaps the running host's Life-Protocol; else safe computer-first fallback.
                if let hostRange = phone?.hostRange,
                    let targetPhoneRange = PhoneVersionFit.parseRange(hostStatus?.targetPhoneProtocolRange),
                    hostRange.overlaps(targetPhoneRange)
                {
                    return .phoneFirst
                }
                return .computerFirst(thenPhone: true, reconnectNote: true)
            }
            return .computerFirst(thenPhone: true, reconnectNote: false)
        }

        if hasComputerUpdate { return .computerOnly }
        if hasPhoneUpdate { return .phoneOnly }
        if phone?.isKnown == false && hostStatus == nil { return .checking }
        return .upToDate
    }
}
