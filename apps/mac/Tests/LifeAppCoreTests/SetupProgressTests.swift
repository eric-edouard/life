import Foundation
import Testing

@testable import LifeAppCore

@MainActor @Suite struct SetupProgressTests {
    @Test("An uncertain setup choice stays paused until an explicit retry saves it")
    func uncertainChoice() async {
        var writes: [String] = []
        var events: [String] = []
        let progress = SetupProgress { args in
            if args.last == "status" { return (0, #""on""#, "") }
            if args[1] == "set" {
                writes.append(args[3])
                return (writes.count < 3 ? 1 : 0, "", "")
            }
            events.append(args[2])
            return (0, "", "")
        }
        await progress.read()
        progress.set(false)
        await progress.pending?.value
        await progress.read()
        progress.reached(.computer)
        #expect(progress.failed && !progress.isOn && events.isEmpty)
        progress.set(true)
        #expect(writes == ["false"])
        progress.reached(.computer)
        await progress.pending?.value
        #expect(progress.failed && !progress.isOn && events.isEmpty)
        progress.retry()
        await progress.pending?.value
        #expect(writes == ["false", "true", "true"])
        #expect(progress.isOn && !progress.failed)
    }

    @Test("The setup switch grants nothing until Start")
    func enableAtStart() async {
        var calls: [[String]] = []
        let progress = SetupProgress { args in
            calls.append(args)
            return (0, #""off""#, "")
        }
        await progress.read()
        progress.set(true)
        progress.reached(.sources)
        #expect(calls.count == 1)
        progress.reached(.computer)
        await progress.pending?.value
        #expect(
            Array(calls.dropFirst()) == [
                ["settings", "set", "reporting.setup", "true", "--setup"],
                ["settings", "setup-report", "computer"],
            ])
    }

    @Test(
        "Start precedes the next step, waits stall, finish closes reporting cleanly, and opt-out stops immediately"
    )
    func captures() async throws {
        for finished in [false, true] {
            var events: [[String]] = []
            let progress = SetupProgress(firstStall: .milliseconds(1)) { args in
                if args == ["settings", "setup-report", "status"] { return (0, #""on""#, "") }
                if args[1] == "setup-report" { events.append(Array(args.dropFirst(2))) }
                return (0, "", "")
            }
            progress.reached(.computer)
            await progress.read()
            #expect(events.isEmpty)
            progress.reached(.computer)
            progress.reached(.sources)
            let end = progress.start(.google, at: .sources)
            for _ in 0..<1000 where events.count < 3 { try await Task.sleep(for: .milliseconds(5)) }
            end(.failed)
            progress.reached(.address)
            let endPick = progress.start(.webAddressPick, at: .address)
            endPick(.failed)
            await progress.pending?.value
            #expect(
                events.map { Array($0.prefix(3)) } == [
                    ["computer"], ["sources"], ["sources", "connect-google", "stalled"],
                    ["sources", "connect-google", "failed"], ["address"],
                    ["address", "web-address-pick", "failed"],
                ])
            #expect(events[2].count == 4 && Int(events[2][3]) != nil)
            #expect(events[3].count == 4 && Int(events[3][3]) != nil)
            #expect(events[5].count == 4 && Int(events[5][3]) != nil)
            let late = progress.start(.qr, at: .messaging)
            if finished { await progress.finish() } else { progress.set(false) }
            late(.ok)
            progress.reached(.backup)
            await progress.pending?.value
            if finished {
                #expect(events.count == 7 && events.last == ["finish"])
            } else {
                #expect(events.count == 6)
            }
        }
    }

    @Test("The setup host maps sign-ins to fixed names and drops arguments, provider output and errors")
    func providers() async throws {
        var events: [[String]] = []
        let host = SetupHost(
            run: { args, _ in
                if args == ["settings", "setup-report", "status"] { return (0, #""on""#, "") }
                if args[0] == "settings" { events.append(Array(args.dropFirst(2))) }
                return (1, "private output", "private error")
            },
            stream: { _, line in
                line("private URL"); return 0
            },
            computer: { fatalError() }, languageMode: { _, _ in fatalError() },
            icloudAccounts: { "" },
            open: { _ in /* Stubbed UI action unused in progress reporting tests. */ },
            activate: { /* Stubbed UI action unused in progress reporting tests. */  },
            closeWindow: { /* Stubbed UI action unused in progress reporting tests. */  },
            signIn: { _, _, _, _ in /* Stubbed UI action unused in progress reporting tests. */ },
            qrImage: { _ in nil },
            defaults: try #require(UserDefaults(suiteName: UUID().uuidString)))
        await host.progress.read()
        _ = await host.run(["connect-google", "example@example.test"])
        for provider in ["claude", "codex", "openrouter", "unknown"] {
            _ = await host.stream(["sign-in", provider]) { _ in
                // Stream output is ignored for sign-in provider mapping checks.
            }
        }
        _ = await host.stream(["sign-in", "codex"]) { line in
            #expect(line == "private URL")
        }
        await host.progress.pending?.value
        #expect(
            events.map { Array($0.dropLast()) } == [
                ["sources", "connect-google", "failed"], ["ai", "sign-in-claude", "ok"],
                ["ai", "sign-in-codex", "ok"], ["ai", "sign-in-openrouter", "ok"],
                ["ai", "sign-in-codex", "ok"],
            ])
        #expect(events.allSatisfy { Int($0.last ?? "") != nil })
    }

    @Test("Read handles off, paired, and failed status reads without turning sharing on")
    func readStatuses() async {
        for (result, expectedOn, expectedPaired) in [
            ((Int32(0), #""off""#, ""), false, false),
            ((Int32(0), #""paired""#, ""), false, true),
            ((Int32(0), "not json", ""), false, false),
            ((Int32(1), #""on""#, "failed"), false, false),
        ] {
            let progress = SetupProgress { _ in result }
            await progress.read()
            #expect(progress.isReady)
            #expect(progress.isOn == expectedOn)
            #expect(progress.paired == expectedPaired)
        }
    }

    @Test("finish drains already-queued address events behind a delayed helper, while opt-out drops queued events")
    func finishDrainsQueuedEventsWhileOptOutStopsImmediately() async throws {
        // 1. finish() drains an already-queued web-address-pick completion behind a delayed prior helper.
        var drained: [[String]] = []
        let (gate, release) = AsyncStream<Void>.makeStream()
        defer { release.finish() }
        let progress = SetupProgress(firstStall: .seconds(60)) { args in
            if args == ["settings", "setup-report", "status"] { return (0, #""on""#, "") }
            if args == ["settings", "setup-report", "address"] {
                for await _ in gate { break }
            }
            if args.count >= 2 && args[1] == "setup-report" {
                drained.append(Array(args.dropFirst(2)))
            }
            return (0, "", "")
        }
        await progress.read()
        progress.reached(.address)
        let endPick = progress.start(.webAddressPick, at: .address)
        endPick(.ok)
        let finishing = Task { await progress.finish() }
        await Task.yield()
        // New events after finish() starts must not enqueue.
        progress.reached(.backup)
        try await Task.sleep(for: .milliseconds(20))
        release.finish()
        await finishing.value
        #expect(
            drained.map { Array($0.prefix(3)) } == [
                ["address"],
                ["address", "web-address-pick", "ok"],
                ["finish"],
            ])

        // 2. Immediate opt-out drops queued events still waiting behind a delayed helper.
        var afterOptOut: [[String]] = []
        var hasAddressBegun = false
        let (gate2, release2) = AsyncStream<Void>.makeStream()
        defer { release2.finish() }
        let optedOut = SetupProgress(firstStall: .seconds(60)) { args in
            if args == ["settings", "setup-report", "status"] { return (0, #""on""#, "") }
            if args == ["settings", "setup-report", "address"] {
                hasAddressBegun = true
                for await _ in gate2 { break }
            }
            if args.count >= 2 && args[1] == "setup-report" {
                afterOptOut.append(Array(args.dropFirst(2)))
            }
            return (0, "", "")
        }
        await optedOut.read()
        optedOut.reached(.address)
        let endPick2 = optedOut.start(.webAddressPick, at: .address)
        endPick2(.ok)
        try await eventually { hasAddressBegun }
        optedOut.set(false)
        release2.finish()
        await optedOut.pending?.value
        #expect(afterOptOut == [["address"]])

        // 3. Concurrent second finish() (e.g., Done tapped while pairing finish is draining) is idempotent and does not cancel finish.
        var concurrentEvents: [[String]] = []
        let (gate3, release3) = AsyncStream<Void>.makeStream()
        defer { release3.finish() }
        let concurrent = SetupProgress(firstStall: .seconds(60)) { args in
            if args == ["settings", "setup-report", "status"] { return (0, #""on""#, "") }
            if args == ["settings", "setup-report", "pair"] {
                for await _ in gate3 { break }
            }
            if args.count >= 2 && args[1] == "setup-report" {
                concurrentEvents.append(Array(args.dropFirst(2)))
            }
            return (0, "", "")
        }
        await concurrent.read()
        concurrent.reached(.pair)
        let firstFinish = Task { await concurrent.finish() }
        await Task.yield()
        let secondFinish = Task { await concurrent.finish() }
        await Task.yield()
        release3.finish()
        await firstFinish.value
        await secondFinish.value
        #expect(concurrentEvents == [["pair"], ["finish"]])
    }
}
