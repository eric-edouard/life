import Foundation

/// Losing focus leaves a Catalyst window on screen. Only focus can mean someone saw a message.
public enum LiveReadVisibility: Sendable, Equatable {
    case active, visibleInactive, offScreen

    public init(isActive: Bool, isInactive: Bool, isMac: Bool = ProcessInfo.processInfo.isMacCatalystApp) {
        if isActive { self = .active } else if isInactive && isMac { self = .visibleInactive } else { self = .offScreen }
    }

    public var isOnScreen: Bool { self != .offScreen }
}
