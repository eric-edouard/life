import Foundation
import LifeAppWire
import Testing

@testable import LifeAppCore

@MainActor private final class Delays {
  var seconds: [Int] = []
  var pending: [AsyncStream<Void>.Continuation] = []

  func wait(_ seconds: Int) async throws {
    self.seconds.append(seconds)
    let (stream, continuation) = AsyncStream<Void>.makeStream()
    pending.append(continuation)
    for await _ in stream { break }
    try Task.checkCancellation()
  }

  func advance() { pending.removeFirst().finish() }
}

@MainActor private func eventually(_ condition: () -> Bool) async throws {
  for _ in 0..<1000 {
    if condition() { return }
    await Task.yield()
  }
  #expect(condition())
}

private func answer(started: Bool = true, paired: Bool = true) throws -> Info {
  try JSONDecoder().decode(
    Info.self,
    from: Data(
      """
      {"started":\(started),"phonePaired":\(paired),"nightlyEveryMinutes":30,"restartAfterSeconds":5,
       "supervised":[["archive"]],"status":{"url":"http://invalid.test/","key":"made-up"},
       "openAtLogin":false,"updateChecks":false}
      """.utf8))
}

@MainActor @Suite struct SupervisorTests {
  // Regression case: mac-helper-startup-recovers (#2916).
  @Test func macHelperStartupRecoversWithBackoffAndOneLaunchHook() async throws {
    let delays = Delays()
    let ready = try answer()
    var replies: [Info?] = [nil, nil, ready, nil, ready]
    var reads = 0
    var children: [Process] = []
    var launch: [Info] = []
    let supervisor = Supervisor(
      readInfo: {
        reads += 1; return replies.removeFirst()
      },
      process: { args in
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sleep")
        p.arguments = ["60"]
        children.append(p)
        return p
      }, refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in [] })
    defer { supervisor.stop() }
    supervisor.onFirstInfo = { launch.append($0) }
    await supervisor.start()
    #expect(reads == 1 && launch.isEmpty && children.isEmpty)
    try await eventually { delays.seconds == [1] }
    delays.advance()
    try await eventually { delays.seconds == [1, 2] }
    #expect(reads == 2 && launch.isEmpty)
    delays.advance()
    try await eventually { delays.seconds == [1, 2, 60] }
    #expect(reads == 3 && children.count == 2 && launch.count == 1)
    #expect(launch.first?.started == true && launch.first?.phonePaired == true)
    await supervisor.refresh()
    try await eventually { delays.seconds.last == 1 }
    #expect(supervisor.info?.started == true && launch.count == 1 && children.count == 2)
    await supervisor.refresh()
    #expect(children.count == 2 && launch.count == 1)
    supervisor.stop()
    let before = reads
    await supervisor.refresh()
    #expect(reads == before)
  }

  @Test func macHelperStartupRecoversAfterProcessLaunchFailureAndRestartReturns() async throws {
    let delays = Delays()
    let ready = try answer()
    var canLaunch = false
    var children: [Process] = []
    var reads = 0
    let supervisor = Supervisor(
      readInfo: {
        reads += 1; return ready
      },
      process: { _ in
        let p = Process()
        p.executableURL = URL(fileURLWithPath: canLaunch ? "/bin/sleep" : "/made-up/missing-helper")
        p.arguments = ["60"]
        children.append(p)
        return p
      }, refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in [] })
    defer { supervisor.stop() }
    await supervisor.start()
    #expect(children.count == 2)
    canLaunch = true
    await supervisor.refresh()
    #expect(children.count == 3 && children.last?.isRunning == true)
    await supervisor.refresh()
    #expect(children.count == 3)
    // Restart makes one failed read attempt and schedules recovery instead of waiting for it.
    let failing = Supervisor(readInfo: { nil }, process: { _ in Process() }, refreshVoice: {}, delay: delays.wait)
    defer { failing.stop() }
    await failing.restart()
    #expect(failing.info == nil)
  }

  @Test func macHelperStartupRecoversWithCappedRetriesAndStopsPendingReads() async throws {
    let delays = Delays()
    var reads = 0
    let supervisor = Supervisor(
      readInfo: {
        reads += 1; return nil
      }, process: { _ in Process() },
      refreshVoice: {}, delay: delays.wait)
    defer { supervisor.stop() }
    await supervisor.start()
    for expected in [1, 2, 4, 8, 16, 32, 60, 60] {
      try await eventually { delays.seconds.count == reads }
      #expect(delays.seconds.last == expected)
      delays.advance()
      let before = reads
      try await eventually { reads > before }
    }
    supervisor.stop()
    let stoppedAt = reads
    for _ in 0..<20 { await Task.yield() }
    #expect(reads == stoppedAt)
  }

  // Regression case: restart-during-refresh-rereads.
  @Test("restart-during-refresh-rereads") func restartDuringRefreshRereads() async throws {
    let stale = try answer()
    let fresh = try answer(started: false)
    let (stream, gate) = AsyncStream<Info>.makeStream()
    var reads = 0
    var launch: [Info] = []
    let supervisor = Supervisor(
      readInfo: {
        reads += 1
        if reads > 1 { return fresh }
        for await info in stream { return info }
        return nil
      },
      process: { _ in
        Issue.record("stale info must not start helpers"); return Process()
      },
      refreshVoice: {}, delay: { _ in try await Task.sleep(for: .seconds(60)) }, readIntegrations: { _ in [] })
    defer { supervisor.stop(); gate.finish() }
    supervisor.onFirstInfo = { launch.append($0) }
    let poll = Task { await supervisor.refresh() }
    try await eventually { reads == 1 }
    await supervisor.restart()
    #expect(reads == 1)
    gate.yield(stale)
    await poll.value
    #expect(reads == 2 && supervisor.info?.started == false)
    #expect(launch.count == 1 && launch.first?.started == false)
  }

  // Regression case: helper-launch-failure-backs-off.
  @Test("helper-launch-failure-backs-off") func helperLaunchFailureBacksOff() async throws {
    let delays = Delays()
    let ready = try answer()
    var reads = 0
    let supervisor = Supervisor(
      readInfo: {
        reads += 1; return ready
      },
      process: { _ in
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/made-up/missing-helper")
        return p
      }, refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in [] })
    defer { supervisor.stop() }
    await supervisor.start()
    for expected in [1, 2, 4, 8, 16, 32, 60, 60] {
      try await eventually { delays.seconds.count == reads }
      #expect(delays.seconds.last == expected)
      delays.advance()
      let before = reads
      try await eventually { reads > before }
    }
  }

  @Test func macHelperStartupRecoversReportsAnUnpairedLifeToTheLaunchHook() async throws {
    let unpaired = try answer(paired: false)
    var first: Info?
    let supervisor = Supervisor(
      readInfo: { unpaired },
      process: { _ in
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/made-up/missing-helper")
        return p
      }, refreshVoice: {},
      delay: { _ in try await Task.sleep(for: .seconds(60)) }, readIntegrations: { _ in [] })
    defer { supervisor.stop() }
    supervisor.onFirstInfo = { first = $0 }
    await supervisor.start()
    #expect(first?.started == true && first?.phonePaired == false)
  }

  @Test func macHelperStartupRecoversWithoutDuplicateConcurrentReads() async throws {
    let ready = try answer(started: false, paired: false)
    let (stream, gate) = AsyncStream<Info>.makeStream()
    var reads = 0
    var hooks = 0
    let supervisor = Supervisor(
      readInfo: {
        reads += 1; if reads > 1 { return ready }; for await info in stream { return info }; return nil
      },
      process: { _ in
        Issue.record("unconfigured Life cannot start helpers"); return Process()
      },
      refreshVoice: {}, delay: { _ in try await Task.sleep(for: .seconds(60)) }, readIntegrations: { _ in [] })
    defer { supervisor.stop(); gate.finish() }
    supervisor.onFirstInfo = { info in
      hooks += 1; #expect(!info.started && !info.phonePaired)
    }
    let first = Task { await supervisor.start() }
    try await eventually { reads == 1 }
    await supervisor.refresh()
    #expect(reads == 1)
    gate.yield(ready)
    await first.value
    #expect(hooks == 1 && reads == 2)
  }
}
