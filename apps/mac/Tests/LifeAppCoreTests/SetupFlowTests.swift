import CoreGraphics
import Foundation
import LifeAppWire
import Testing

@testable import LifeAppCore

/// A made-up gateway for the web address: the name it shows and the lines a pick streams.
private struct Gateway: WebAddressGateway {
    var name: String? = "k3f9q2m7xa.hostedbyme.app"
    var lines: [WebAddressPickLine] = []

    func webAddress() async -> WebAddressStatus? {
        let name = name.map { #""\#($0)""# } ?? "null"
        return try? JSONDecoder().decode(
            WebAddressStatus.self, from: Data(#"{"address":null,"expires":null,"name":\#(name)}"#.utf8))
    }

    func checkWebAddress(_ name: String) async -> WebAddressCheck? { nil }

    func pickWebAddress(_ name: String?, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        for each in lines { await line(each) }
    }
}

/// Setup on made-up ports: the helper answers what `replies` says (else nothing, exit 0), every run is kept, the window's
/// close is counted, and a short wait doesn't wait.
@MainActor private final class Replay {
    var info: Info
    var ran: [[String]] = []
    var closed = 0
    var replies: [String: SetupHost.Ran] = [:]
    let defaults: UserDefaults
    let supervisor: Supervisor

    init(started: Bool = true, paired: Bool = false) throws {
        info = try answer(started: started, paired: paired, wanted: [])
        let suite = "setup-flow-\(UUID().uuidString)"
        defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        var read: (@MainActor () -> Info)?
        supervisor = Supervisor(
            readInfo: { read?() },
            process: { _ in
                let p = Process()
                p.executableURL = URL(filePath: "/usr/bin/true")
                return p
            }, refreshVoice: {}, readIntegrations: { _ in [] })
        read = { self.info }
    }

    func setup(step: SetupStep? = nil, gateway: Gateway = Gateway()) -> Setup {
        Setup(
            supervisor: supervisor, step: step,
            host: SetupHost(
                run: { args, _ in
                    self.ran.append(args)
                    return self.replies[args.joined(separator: " ")] ?? (0, "", "")
                },
                stream: { _, _ in 0 }, computer: { nil }, languageMode: { _, _ in .local }, icloudAccounts: { "" },
                open: { _ in }, activate: {}, closeWindow: { self.closed += 1 }, signIn: { _, _, _ in },
                qrImage: { _ in
                    CGContext(
                        data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)?.makeImage()
                },
                defaults: defaults,
                sleep: { wait in
                    // The 3 s after a pairing passes at once; the code's 5 minutes don't pass in a test.
                    if wait > .seconds(10) { try await Task.sleep(for: wait) }
                }),
            gateway: { gateway })
    }
}

@MainActor @Suite struct SetupFlowTests {
    @Test("setup-flow-order: steps come in the catalog's order, an answered one skipped, and the place is kept")
    func stepsInOrderSkippedAndKept() async throws {
        let replay = try Replay()
        let setup = replay.setup()
        defer { replay.supervisor.stop() }
        await replay.supervisor.refresh()
        await setup.address.read()
        // Started: "you" is answered. Not answered yet: the AI (not working), far (no pick), the copy (none).
        #expect(setup.live == [.computer, .ai, .langs, .sources, .messaging, .far, .backup, .phone, .address])
        #expect(setup.step == .computer && !setup.canGoBack)
        setup.advance()
        #expect(setup.step == .ai && setup.canGoBack)
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "ai")
        setup.back()
        #expect(setup.step == .computer)
        setup.advance()
        // Opened again (macOS's Quit & Reopen): the same step.
        #expect(replay.setup().step == .ai)
    }

    @Test(
        "setup-explicit-known-step: a step opened from outside stays though answered; the address is skipped without a name"
    )
    func explicitStepStaysAndAddressSkips() async throws {
        let replay = try Replay()
        let setup = replay.setup(gateway: Gateway(name: nil))
        await replay.supervisor.refresh()
        await setup.address.read()
        #expect(!setup.live.contains(.address) && !setup.live.contains(.you))
        setup.jump(to: .you)
        #expect(setup.step == .you && setup.live.contains(.you))
        setup.pause()
        #expect(!setup.live.contains(.you))
    }

    @Test("setup-phone-pairs: pairing on the phone step goes to the address, or ends setup when there is none to pick")
    func phonePairingGoesToAddressOrFinishes() async throws {
        for hasName in [true, false] {
            let replay = try Replay()
            replay.replies["pair --link"] = (0, "https://example.test/pair?code=ABC123\n", "")
            let setup = replay.setup(step: .phone, gateway: Gateway(name: hasName ? "k3f9q2m7xa.hostedbyme.app" : nil))
            await replay.supervisor.refresh()
            setup.enterPhone()
            try await eventually { setup.pairingCode == "ABC123" }
            #expect(setup.qr != nil && !setup.pairedAtEntry)
            replay.info = try answer(paired: true, wanted: [])
            await setup.refresh()
            #expect(setup.paired)
            if hasName {
                try await eventually { setup.step == .address }
                #expect(replay.closed == 0)
            } else {
                try await eventually { replay.closed == 1 }
                #expect(replay.defaults.string(forKey: Setup.keptStep) == nil)
            }
        }
    }

    @Test("setup-phone-paired-at-entry: a phone already paired when he comes never closes the window")
    func aPhonePairedBeforeNeverCloses() async throws {
        let replay = try Replay(paired: true)
        let setup = replay.setup(step: .phone)
        await replay.supervisor.refresh()
        setup.enterPhone()
        await setup.refresh()
        #expect(setup.pairedAtEntry && !setup.paired && replay.closed == 0)
    }

    @Test("web-address-phases: a pick ends ready, waiting, refused back at picking, or later")
    func addressPickerPhases() async throws {
        let replay = try Replay()
        let cases: [([WebAddressPickLine], WebAddressPicker.Phase)] = [
            (
                [.stage(.name), .stage(.certificate), .done(address: "https://sam.hostedbyme.app")],
                .ready(address: "https://sam.hostedbyme.app")
            ),
            ([.stage(.name), .waiting], .waiting),
            ([.refused(why: "Taken.")], .picking),
            ([.error("Life’s gateway didn’t answer.")], .later),
        ]
        for (lines, phase) in cases {
            let picker = WebAddressPicker(supervisor: replay.supervisor) { Gateway(lines: lines) }
            await picker.read()
            #expect(picker.shown == "k3f9q2m7xa" && picker.picked == "k3f9q2m7xa" && picker.canContinue)
            await picker.pick()
            #expect(picker.phase == phase)
            if phase == .picking { #expect(picker.refused == "Taken.") }
        }
        // His own name, typed: Continue waits on the relay's word; no gateway at all is "later".
        let alone = WebAddressPicker(supervisor: replay.supervisor) { nil }
        alone.pickOwn()
        alone.type("My Name!")
        #expect(alone.name == WebAddressName.typed("My Name!") && alone.check == .checking && !alone.canContinue)
        await alone.pick()
        #expect(alone.phase == .later)
    }
}
