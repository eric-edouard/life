import Foundation
import Observation

/// The latest navigation intent, independent of when answers or notification reads finish.
public struct ThreadScroll: Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        case follow(UUID?), pendingFocus, focus(String), row(UUID), resumeFollowing
    }
    public enum Destination: Equatable, Sendable {
        case bottom, offset(Double)
    }
    public struct Frame: Equatable, Sendable {
        public let top, height: Double
        public init(top: Double, height: Double) {
            self.top = top
            self.height = height
        }
    }
    public struct Move: Equatable, Sendable {
        public let request: UUID
        public let destination: Destination
    }

    public private(set) var request = UUID()
    public private(set) var target: Target = .follow(nil)
    public var paused = false

    public init() {}

    public mutating func go(_ target: Target) {
        self = Self()
        self.target = target
    }

    /// A notification read may resolve only the request that started it.
    public mutating func resolve(_ ref: String?, request: UUID) {
        guard self.request == request, target == .pendingFocus else { return }
        target = ref.map(Target.focus) ?? .resumeFollowing
    }

    mutating func retargetAnswer(_ id: UUID) { target = .follow(id) }

    public func answerID(latest: UUID?) -> UUID? {
        switch target {
        case .follow(let id): id ?? latest
        case .pendingFocus, .resumeFollowing: latest
        default: nil
        }
    }

    public func move(latest: UUID?, frame: Frame?, viewport: Double) -> Move? {
        guard !paused else { return nil }
        let destination: Destination
        switch target {
        case .pendingFocus: return nil
        case .focus, .row:
            guard let frame else { return nil }
            destination = .offset(frame.top)
        case .follow, .resumeFollowing:
            let id = answerID(latest: latest)
            if let frame, viewport > 0, frame.height >= viewport {
                destination = .offset(frame.top)
            } else if let id, id != latest {
                guard let frame else { return nil }
                destination = .offset(max(0, (frame.top + frame.height) - viewport))
            } else {
                destination = .bottom
            }
        }
        return Move(request: request, destination: destination)
    }

    /// A missed notification leaves the viewport in place; following resumes on subsequent content changes.
    public func destination(of move: Move?, after previous: Move?) -> Destination? {
        guard let move, target != .resumeFollowing || previous?.request == move.request else { return nil }
        return move.destination
    }
}

/// One editable row per ref in the thread. Repeated mentions link to its first rendered row.
@MainActor @Observable
public final class ThreadRowSlots {
    public nonisolated struct FocusFrame: Equatable, Sendable {
        public let request: UUID
        public let frame: ThreadScroll.Frame
        public init(request: UUID, frame: ThreadScroll.Frame) {
            (self.request, self.frame) = (request, frame)
        }
    }
    private var slots: [String: [UUID]] = [:]
    private var visibleOpenRows: [(id: UUID, ref: String)] = []
    public var opened: String? { visibleOpenRows.last?.ref }

    /// The latest opened or focused visible row, falling back to the others when it leaves.
    public func visibleOpen(_ ref: String?, id: UUID) {
        visibleOpenRows.removeAll { $0.id == id }
        if let ref { visibleOpenRows.append((id, ref)) }
    }
    public var focusFrame: FocusFrame?

    public init() {}

    public func owner(_ ref: String) -> UUID? { slots[ref]?.first }
    public func register(_ ref: String, id: UUID) {
        if slots[ref]?.contains(id) != true { slots[ref, default: []].append(id) }
    }
    public func unregister(_ ref: String, id: UUID) {
        visibleOpen(nil, id: id)
        slots[ref]?.removeAll { $0 == id }
        if slots[ref]?.isEmpty == true { slots[ref] = nil }
    }
}
