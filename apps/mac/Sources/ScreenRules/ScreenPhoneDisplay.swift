import Foundation
import os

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

/// Pure display-switch lifecycle state for `ScreenView`: tracks physical vs. virtual phone screen transitions,
/// pending cancellations, and idempotent re-selection so every edge case is unit-tested.
public struct ScreenDisplaySwitch: Sendable {
    public enum PhysicalAction: Equatable, Sendable {
        case noop
        case switchTo(UInt32, tearDownVirtual: Bool)
    }

    public enum PhoneAction: Equatable, Sendable {
        case noop
        case create(ScreenPhoneDisplay.Spec, hadActiveVirtual: Bool)
    }

    public private(set) var activeDisplay: UInt32?
    public private(set) var lastPhysicalDisplay: UInt32?
    public private(set) var virtualDisplayID: UInt32?
    public private(set) var virtualSpec: ScreenPhoneDisplay.Spec?
    public private(set) var isPendingVirtual = false

    public init() {}

    /// Records that `display` is now actively streaming.
    public mutating func didShow(_ display: UInt32) {
        activeDisplay = display
        if display == virtualDisplayID {
            isPendingVirtual = false
        } else {
            lastPhysicalDisplay = display
        }
    }

    /// User selected a physical display. Always cancels a pending or active virtual display even if `id == activeDisplay`.
    public mutating func requestPhysical(_ id: UInt32) -> PhysicalAction {
        let hasVirtual = virtualDisplayID != nil || isPendingVirtual
        guard hasVirtual || id != activeDisplay else { return .noop }
        virtualDisplayID = nil
        virtualSpec = nil
        isPendingVirtual = false
        return .switchTo(id, tearDownVirtual: hasVirtual)
    }

    /// User selected "Phone screen". No-op if already active or pending with the same clamped spec.
    public mutating func requestPhoneScreen(_ raw: ScreenPhoneDisplay.Spec) -> PhoneAction {
        let spec = ScreenPhoneDisplay.clamp(width: raw.width, height: raw.height)
        if virtualDisplayID != nil || isPendingVirtual, virtualSpec == spec {
            return .noop
        }
        let hadActiveVirtual = virtualDisplayID != nil && activeDisplay == virtualDisplayID
        virtualDisplayID = nil
        virtualSpec = spec
        isPendingVirtual = true
        return .create(spec, hadActiveVirtual: hadActiveVirtual)
    }

    /// Records the newly created virtual display ID while capture waits for it to appear.
    public mutating func didCreateVirtual(_ id: UInt32) {
        virtualDisplayID = id
        isPendingVirtual = true
    }

    /// Clears virtual display state on failure/timeout and returns the physical display to restore (if any).
    public mutating func didFailVirtual() -> UInt32? {
        virtualDisplayID = nil
        virtualSpec = nil
        isPendingVirtual = false
        return lastPhysicalDisplay
    }

    /// Clears all virtual state on teardown.
    public mutating func resetVirtual() {
        virtualDisplayID = nil
        virtualSpec = nil
        isPendingVirtual = false
    }
}

/// Races an async lookup against an independent deadline so even a cancellation-insensitive system call cannot block
/// recovery past `seconds`.
public enum ScreenDeadline {
    @preconcurrency
    public static func run<T: Sendable>(
        seconds: Double,
        operation: @escaping @Sendable () async throws -> T?
    ) async throws -> T? {
        try await withCheckedThrowingContinuation { continuation in
            let state = OSAllocatedUnfairLock<CheckedContinuation<T?, any Error>?>(initialState: continuation)
            let finish: @Sendable (Result<T?, any Error>) -> Void = { result in
                let pending = state.withLock { current -> CheckedContinuation<T?, any Error>? in
                    defer { current = nil }
                    return current
                }
                pending?.resume(with: result)
            }
            let work = Task {
                do {
                    finish(.success(try await operation()))
                } catch {
                    finish(.failure(error))
                }
            }
            let timer = Task {
                do {
                    try await Task.sleep(for: .seconds(seconds))
                } catch {
                    return
                }
                work.cancel()
                finish(.success(nil))
            }
            Task {
                _ = await work.result
                timer.cancel()
            }
        }
    }

    /// Races a completion-handler API against a deadline, guaranteeing the continuation is resumed exactly once even if
    /// the system drops the completion block without invoking it (e.g. `SCScreenshotManager.captureImage`).
    @preconcurrency
    public static func callback<T: Sendable>(
        seconds: Double,
        isolation: isolated (any Actor)? = #isolation,
        start: (@escaping @Sendable (Result<T?, any Error>) -> Void) -> Void
    ) async throws -> T? {
        try await withCheckedThrowingContinuation { continuation in
            let state = OSAllocatedUnfairLock<CheckedContinuation<T?, any Error>?>(initialState: continuation)
            let finish: @Sendable (Result<T?, any Error>) -> Void = { result in
                let pending = state.withLock { current -> CheckedContinuation<T?, any Error>? in
                    defer { current = nil }
                    return current
                }
                pending?.resume(with: result)
            }
            let timer = Task {
                do {
                    try await Task.sleep(for: .seconds(seconds))
                } catch {
                    return
                }
                finish(.success(nil))
            }
            start { result in
                timer.cancel()
                finish(result)
            }
        }
    }
}
