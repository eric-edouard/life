import Foundation

/// The latest navigation intent, independent of when answers or notification reads finish.
public struct ThreadScroll: Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        case follow(UUID?), focus(String?), row(UUID)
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
        guard self.request == request, target == .focus(nil) else { return }
        target = .focus(ref)
    }

    mutating func retargetAnswer(_ id: UUID) { target = .follow(id) }

    public func answerID(latest: UUID?) -> UUID? {
        if case .follow(let id) = target { return id ?? latest }
        return nil
    }

    public func move(latest: UUID?, frame: Frame?, viewport: Double) -> Move? {
        guard !paused else { return nil }
        let destination: Destination
        switch target {
        case .focus, .row:
            guard let frame else { return nil }
            destination = .offset(frame.top)
        case .follow(let id):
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
}
