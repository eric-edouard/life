import QuartzCore
import XCTest

/// Proof that an action moved nothing, read from every frame the app drew (`StillnessRecorder`, in `LifeUI/Stillness.swift`):
/// a look now and then from outside the app misses a jump that comes back.
extension FlowTest {
    /// Where each named thing was drawn on one display frame, and how opaque. One name twice is two things drawn.
    internal struct DrawnFrame: Decodable {
        internal let t: Double
        internal let m: [String: [[Double]]]
    }

    /// Every frame drawn since the launch, in order.
    internal func drawnFrames() throws -> [DrawnFrame] {
        let text = try String(contentsOf: dir.appending(path: "frames.jsonl"), encoding: .utf8)
        // The last line may still be being written.
        return try text.split(separator: "\n", omittingEmptySubsequences: false).dropLast()
            .map { try JSONDecoder().decode(DrawnFrame.self, from: Data($0.utf8)) }
    }

    /// Runs `action`, watches `seconds` of what follows, and fails on the first thing on screen before it that moved,
    /// changed size, went, dimmed or was drawn twice on any frame. `mayGo`: what the action itself takes away (its buttons), which may
    /// fade where it stands but never move. `once`: what the action opens; watched from the first frame it stands
    /// where it stays across the page, so the page coming in is no move and all that loads after it is.
    internal func nothingMoves(
        during seconds: Double, mayGo: [String] = [], once opened: String? = nil, _ action: () -> Void
    ) throws {
        var start = CACurrentMediaTime()
        action()
        Thread.sleep(forTimeInterval: max(0, seconds - (CACurrentMediaTime() - start)))
        let frames = try drawnFrames()
        if let opened {
            let stays = try XCTUnwrap(frames.last?.m[opened]?.first, "\(opened) never came")
            start = try XCTUnwrap(
                frames.first { frame in
                    guard frame.t > start, let now = frame.m[opened]?.first else { return false }
                    return abs(now[0] - stays[0]) < 0.5 && abs(now[2] - stays[2]) < 0.5 && now[4] > 0.95
                }?.t, "\(opened) never stood still")
        }
        let before = try XCTUnwrap(frames.last { $0.t <= start }, "no frame drawn before it")
        XCTAssertFalse(before.m.isEmpty, "nothing on screen has a name (`stands(as:)`)")
        let after = frames.filter { $0.t > start }
        XCTAssertFalse(after.isEmpty, "no frame drawn after it")
        var shifts: [String] = []
        for (name, places) in before.m.sorted(by: { $0.key < $1.key }) {
            guard let place = places.first else { continue }
            let mayLeave = mayGo.contains { name.hasPrefix($0) }
            // The furthest it got, and when it began.
            var (worst, began, leastOpaque): (Double, Double?, Double) = (0, nil, 1)
            // One laid over its copy moves nothing, yet both are there: as many whole ones as before, never more.
            let whole = { (drawn: [[Double]]) in drawn.count { ($0.last ?? 0) > 0.95 } }
            let doubled = after.first { whole($0.m[name] ?? []) > whole(places) }
            for frame in after {
                let now = frame.m[name] ?? []
                let moved = now.map { zip($0, place).prefix(4).map { abs($0 - $1) }.max() ?? 0 }.max() ?? 0
                if moved > 1, began == nil { began = frame.t - start }
                worst = max(worst, moved)
                leastOpaque = min(leastOpaque, now.reduce(0) { $0 + ($1.last ?? 0) })
            }
            if let began {
                shifts.append(
                    "\(name) moved \(Int(worst.rounded())) pt, from \(began.formatted(.number.precision(.fractionLength(2)))) s"
                )
            }
            if let doubled {
                shifts.append(
                    "\(name) drawn twice, from \((doubled.t - start).formatted(.number.precision(.fractionLength(2)))) s"
                )
            }
            if !mayLeave, leastOpaque < 0.95 { shifts.append("\(name) went or dimmed to \(leastOpaque)") }
        }
        let drawn = XCTAttachment(contentsOfFile: dir.appending(path: "frames.jsonl"))
        drawn.lifetime = .keepAlways
        add(drawn)
        XCTAssertTrue(shifts.isEmpty, "\n" + shifts.joined(separator: "\n"))
    }

    /// Fails if, on any frame drawn since the launch, one of these stood twice or above one it follows.
    internal func keepTheirOrder(_ names: [String]) throws {
        for frame in try drawnFrames() {
            let tops = names.map { frame.m[$0] ?? [] }
            let shown = tops.compactMap { $0.first?[1] }
            guard tops.contains(where: { $0.count > 1 }) || shown != shown.sorted() else { continue }
            XCTFail("at \(frame.t): \(zip(names, tops).map { "\($0) \($1)" }.joined(separator: "\n"))")
            return
        }
    }

    /// Moves the scenario on by itself, each step at its seconds from now.
    internal func steps(at times: [Double]) {
        let file = dir.appending(path: "step")
        for (i, time) in times.enumerated() {
            let item = DispatchWorkItem { @Sendable in
                do { try String(i + 1).write(to: file, atomically: true, encoding: .utf8) } catch {
                    XCTFail("step \(i + 1) not written: \(error)")
                }
            }
            scheduledSteps.append(item)
            DispatchQueue.global().asyncAfter(deadline: .now() + time, execute: item)
        }
    }
}
