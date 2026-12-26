import Foundation
import LifeAppCore
import LifeAppWire
import Testing

/// Mac unlock onboarding step: enables `host.unlockFromPhone`, guides Login Items approval for the embedded root
/// daemon and Accessibility permission, and supports skipping cleanly with "Not now".
@MainActor
@Suite(.serialized)
internal struct SetupUnlockTests {
    @MainActor
    private final class Rig {
        var settings: [String: [String: Bool]] = [:]
        var access: [String: String] = ["accessibility": "needed", "screen_recording": "done", "microphone": "done"]
        var daemonStatus: UnlockDaemonStatus = .notRegistered
        var registeredCount = 0
        var openedLoginItems = 0
        var askedAccessibility = 0
        var writes: [(String, String)] = []
        let defaults: UserDefaults
        let supervisor: Supervisor
        let setup: Setup

        init(started: Bool, step: SetupStep = .unlock) throws {
            let suite = "SetupUnlockTests.\(UUID().uuidString)"
            defaults = try #require(UserDefaults(suiteName: suite))
            defaults.removePersistentDomain(forName: suite)
            let fixtureURL = URL(filePath: #filePath)
                .deletingLastPathComponent()
                .appending(path: "../../../../fixtures/wire/life/life_app.json")
                .standardized
            var object = try #require(
                JSONSerialization.jsonObject(with: Data(contentsOf: fixtureURL)) as? [String: Any])
            object["started"] = started
            object["fullDiskAccess"] = true
            object["phonePaired"] = false
            let info = try JSONDecoder().decode(Info.self, from: JSONSerialization.data(withJSONObject: object))
            supervisor = Supervisor(
                readInfo: { .success(info) },
                process: { _ in
                    let p = Process()
                    p.executableURL = URL(filePath: "/usr/bin/true")
                    return p
                },
                refreshVoice: { 0 },
                readIntegrations: { _ in .success([]) })
            var rigBox: Rig?
            let host = SetupHost(
                run: { args, _ in rigBox?.run(args) ?? (0, "{}", "") },
                stream: { _, _ in 0 },
                computer: { .failure(.unreachable) },
                languageMode: { _, _ in .failure(.unreachable) },
                icloudAccounts: { "" },
                open: { _ in },
                activate: {},
                closeWindow: {},
                signIn: { _, _, _, _ in },
                qrImage: { _ in nil },
                defaults: defaults,
                sleep: { _ in },
                unlockDaemonStatus: { rigBox?.daemonStatus ?? .notRegistered },
                registerUnlockDaemon: {
                    rigBox?.registeredCount += 1
                    if rigBox?.daemonStatus == .notRegistered {
                        rigBox?.daemonStatus = .requiresApproval
                    }
                    return rigBox?.daemonStatus ?? .notRegistered
                },
                openLoginItems: { rigBox?.openedLoginItems += 1 })
            setup = Setup(supervisor: supervisor, step: step, host: host)
            rigBox = self
        }

        private func run(_ args: [String]) -> SetupHost.Ran {
            if args.starts(with: ["settings", "set"]), args.count > 3 {
                writes.append((args[2], args[3]))
                let parts = args[2].split(separator: ".").map(String.init)
                if parts.count == 2 { settings[parts[0], default: [:]][parts[1]] = args[3] == "true" }
                return (0, "{}", "")
            }
            if args == ["settings"] {
                let data = (try? JSONEncoder().encode(settings)) ?? Data("{}".utf8)
                return (0, String(bytes: data, encoding: .utf8) ?? "{}", "")
            }
            if args == ["computer-screen", "status"] {
                let data = (try? JSONEncoder().encode(access)) ?? Data("{}".utf8)
                return (0, String(bytes: data, encoding: .utf8) ?? "{}", "")
            }
            if args == ["computer-screen", "ask", "accessibility"] {
                askedAccessibility += 1
                return (0, "{}", "")
            }
            return (0, "{}", "")
        }
    }

    @Test("unlock-onboarding: turns on unlock, registers daemon, guides Login Items then Accessibility, then advances")
    internal func guidesThroughDaemonApprovalAndAccessibility() async throws {
        let rig = try Rig(started: false)
        await rig.supervisor.refresh()
        await rig.setup.enterUnlock()

        #expect(rig.setup.step == .unlock)
        #expect(rig.setup.unlockAnswer == "Turn it on")
        #expect(rig.setup.canLeaveUnlockOff)

        await rig.setup.answerUnlock()
        #expect(rig.writes.contains { $0.0 == "host.unlockFromPhone" && $0.1 == "true" })
        #expect(rig.registeredCount == 1)
        #expect(rig.openedLoginItems == 1)
        #expect(rig.setup.unlockNeedsLoginItemsApproval)
        #expect(rig.supervisor.unlockDaemonNeedsApproval)
        #expect(rig.setup.unlockAnswer == "Open Login Items")

        // User approves Life in Login Items; next step asks for Accessibility.
        rig.daemonStatus = .enabled
        await rig.setup.readUnlockAccess()
        #expect(!rig.setup.unlockNeedsLoginItemsApproval)
        #expect(!rig.supervisor.unlockDaemonNeedsApproval)
        #expect(rig.setup.unlockAnswer == "Allow Accessibility")

        await rig.setup.answerUnlock()
        #expect(rig.askedAccessibility == 1)
        #expect(rig.setup.unlockAskedAccessibility)

        // Accessibility granted: button turns to Continue and advances to You.
        rig.access["accessibility"] = "done"
        await rig.setup.readUnlockAccess()
        #expect(rig.setup.unlockAnswer == "Continue")
        #expect(!rig.setup.canLeaveUnlockOff)

        await rig.setup.answerUnlock()
        #expect(rig.setup.step == .you)
    }

    @Test("unlock-onboarding-skip: Not now leaves unlock off and advances cleanly")
    internal func notNowSkipsCleanly() async throws {
        let rig = try Rig(started: false)
        await rig.supervisor.refresh()
        await rig.setup.enterUnlock()

        await rig.setup.leaveUnlockOff()
        #expect(rig.writes.contains { $0.0 == "host.unlockFromPhone" && $0.1 == "false" })
        #expect(rig.setup.step == .you)
    }

    @Test("unlock-onboarding-alone: opened after setup shows Done when ready and closes cleanly")
    internal func openedAloneClosesWhenReady() async throws {
        let rig = try Rig(started: true)
        rig.settings = ["host": ["unlockFromPhone": true]]
        rig.daemonStatus = .enabled
        rig.access["accessibility"] = "done"
        await rig.supervisor.refresh()
        await rig.setup.enterUnlock()

        #expect(rig.setup.unlockAnswer == "Done")
        #expect(!rig.setup.canLeaveUnlockOff)
        await rig.setup.answerUnlock()
        #expect(rig.setup.closingState != nil)
    }
}
