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
        var access: PermissionState? = .off
        var paired = true
        var failsRead = false
        var failsWrite = false
        var failsRegistration = false
        var unregisterCount = 0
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
            weak var rigBox: Rig?
            object["phonePaired"] = true
            let info = try JSONDecoder().decode(Info.self, from: JSONSerialization.data(withJSONObject: object))
            supervisor = Supervisor(
                readInfo: {
                    guard let rig = rigBox else { return .success(info) }
                    if rig.failsRead { return .failure(.unreachable) }
                    object["phonePaired"] = rig.paired
                    object["unlockFromPhone"] = rig.settings["host"]?["unlockFromPhone"] == true
                    guard let data = try? JSONSerialization.data(withJSONObject: object),
                        let loaded = try? JSONDecoder().decode(Info.self, from: data)
                    else { return .failure(.decode) }
                    return .success(loaded)
                },
                process: { _ in
                    let p = Process()
                    p.executableURL = URL(filePath: "/usr/bin/true")
                    return p
                },
                refreshVoice: { 0 },
                readIntegrations: { _ in .success([]) })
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
                    if [.notRegistered, .notFound].contains(rigBox?.daemonStatus), rigBox?.failsRegistration == false {
                        rigBox?.daemonStatus = .requiresApproval
                    }
                    return rigBox?.daemonStatus ?? .notRegistered
                },
                openLoginItems: { rigBox?.openedLoginItems += 1 },
                readPermissions: { _ in
                    var snapshot = PermissionsSnapshot()
                    snapshot.states[.accessibility] = rigBox?.access
                    return snapshot
                },
                askPermission: { id, _ in
                    #expect(id == .accessibility)
                    rigBox?.askedAccessibility += 1
                })
            setup = Setup(supervisor: supervisor, step: step, host: host)
            rigBox = self
            supervisor.onUnlockFromPhone = { [weak self] enabled in
                guard !enabled, let self, daemonStatus == .enabled || daemonStatus == .requiresApproval else { return }
                unregisterCount += 1
                daemonStatus = .notRegistered
            }
        }

        private func run(_ args: [String]) -> SetupHost.Ran {
            if args.starts(with: ["settings", "set"]), args.count > 3 {
                writes.append((args[2], args[3]))
                if failsWrite { return (1, "", "refused") }
                let parts = args[2].split(separator: ".").map(String.init)
                if parts.count == 2 { settings[parts[0], default: [:]][parts[1]] = args[3] == "true" }
                return (0, "{}", "")
            }
            if args == ["settings"] {
                let data = (try? JSONEncoder().encode(settings)) ?? Data("{}".utf8)
                return (0, String(bytes: data, encoding: .utf8) ?? "{}", "")
            }
            return (0, "{}", "")
        }
    }

    @Test("Switch stays off through registration, background approval and Accessibility")
    func guidesThroughDaemonApprovalAndAccessibility() async throws {
        let rig = try Rig(started: true)
        await rig.supervisor.refresh()
        await rig.setup.enterUnlock()
        #expect(rig.registeredCount == 0)
        #expect(rig.setup.unlock.action == .register)
        await rig.setup.answerUnlock()
        #expect(rig.registeredCount == 1)
        #expect(rig.setup.unlockAnswer == "Open Login Items")
        #expect(!rig.supervisor.unlockDaemonNeedsApproval)
        await rig.setup.answerUnlock()
        #expect(rig.openedLoginItems == 1)
        rig.daemonStatus = .enabled
        await rig.setup.readUnlockAccess()
        #expect(rig.setup.unlock.action == .accessibility)
        #expect(rig.setup.unlock.canLeaveOff)
        await rig.setup.answerUnlock()
        #expect(rig.askedAccessibility == 1)
        #expect(rig.writes.isEmpty)
        rig.access = .on
        await rig.setup.readUnlockAccess()
        #expect(rig.setup.unlockAnswer == "Turn it on")
        await rig.setup.answerUnlock()
        #expect(rig.writes.count == 1)
        #expect(rig.writes.first?.0 == "host.unlockFromPhone")
        #expect(rig.writes.first?.1 == "true")
        #expect(rig.setup.unlock.action == .finish)
        await rig.setup.answerUnlock()
        #expect(rig.setup.closingState == .connected)
        #expect(rig.unregisterCount == 0)
    }

    @Test("Pair before any registration, even when a phone disappears between reading and tapping")
    func requiresPhone() async throws {
        let rig = try Rig(started: true)
        await rig.supervisor.refresh()
        await rig.setup.enterUnlock()
        rig.paired = false
        await rig.setup.answerUnlock()
        #expect(rig.setup.unlock.action == .pair)
        await rig.setup.answerUnlock()
        #expect(rig.setup.step == .pair)
        #expect(rig.registeredCount == 0 && rig.writes.isEmpty)
    }

    @Test("Not now before opt-in changes nothing and first run advances cleanly")
    func notNowSkipsCleanly() async throws {
        let rig = try Rig(started: false)
        await rig.supervisor.refresh()
        await rig.setup.enterUnlock()
        await rig.setup.leaveUnlockOff()
        #expect(rig.writes.isEmpty && rig.registeredCount == 0)
        #expect(rig.setup.step == .ai)
    }

    @Test("Closing or declining a partial visit drops only its helper and does not resume it on restart")
    func cancelPartial() async throws {
        for close in [true, false] {
            let rig = try Rig(started: true)
            await rig.supervisor.refresh()
            rig.setup.jump(to: .unlock)
            await rig.setup.enterUnlock()
            await rig.setup.answerUnlock()
            rig.defaults.set(true, forKey: Setup.returningFromSettings)
            if close {
                rig.setup.pause()
            } else {
                rig.daemonStatus = .enabled
                await rig.setup.readUnlockAccess()
                await rig.setup.leaveUnlockOff()
            }
            #expect(rig.unregisterCount == 1 && rig.writes.isEmpty)
            #expect(!rig.defaults.bool(forKey: Setup.returningFromSettings))
            let reopened = Setup(supervisor: rig.supervisor, host: rig.setup.host)
            #expect(reopened.step != .unlock)
        }
    }

    @Test("Repeated activation reads never register again and unpairing releases a staged helper")
    func unpairDuringApproval() async throws {
        let rig = try Rig(started: true)
        await rig.supervisor.refresh()
        await rig.setup.enterUnlock()
        await rig.setup.answerUnlock()
        await rig.setup.refresh()
        await rig.setup.refresh()
        #expect(rig.registeredCount == 1 && rig.openedLoginItems == 0)
        rig.paired = false
        await rig.setup.refresh()
        #expect(rig.setup.unlock.action == .pair)
        #expect(rig.unregisterCount == 1 && rig.writes.isEmpty)
    }

    @Test("A new Mac, where macOS has never seen the helper, can set up unlock")
    func neverRegisteredHelper() async throws {
        let rig = try Rig(started: false)
        await rig.supervisor.refresh()
        rig.daemonStatus = .notFound
        await rig.setup.enterUnlock()
        #expect(rig.setup.unlockAnswer == "Set up unlock")
        rig.failsRegistration = true
        await rig.setup.answerUnlock()
        #expect(rig.setup.saveWhy != nil)
        #expect(rig.setup.unlockAnswer == "Try again")
        rig.failsRegistration = false
        await rig.setup.answerUnlock()
        #expect(rig.registeredCount == 2)
        #expect(rig.setup.unlock.action == .loginItems)
    }

    @Test("Registration failure, unknown access and a failed save never advance")
    func failedPrerequisites() async throws {
        let rig = try Rig(started: true)
        await rig.supervisor.refresh()
        rig.failsRegistration = true
        await rig.setup.enterUnlock()
        await rig.setup.answerUnlock()
        #expect(rig.registeredCount == 1)
        #expect(rig.setup.saveWhy != nil)
        rig.daemonStatus = .enabled
        rig.access = nil
        await rig.setup.readUnlockAccess()
        #expect(rig.setup.unlock.action == .retry)
        #expect(rig.writes.isEmpty)
        rig.access = .on
        await rig.setup.readUnlockAccess()
        rig.failsWrite = true
        await rig.setup.answerUnlock()
        #expect(rig.setup.saveWhy != nil)
        #expect(rig.setup.unlock.action == .enable)
        #expect(rig.setup.closingState == nil)
    }

    @Test("A configured Mac hands off to the phone only while the host and grants are confirmed")
    func openedAloneClosesWhenReady() async throws {
        let rig = try Rig(started: true)
        rig.settings = ["host": ["unlockFromPhone": true]]
        await rig.supervisor.refresh()
        await rig.setup.enterUnlock()
        #expect(rig.registeredCount == 0)
        rig.daemonStatus = .enabled
        rig.access = .on
        await rig.setup.readUnlockAccess()
        #expect(rig.setup.unlockAnswer == "Done")
        #expect(!rig.setup.unlock.canLeaveOff)
        rig.access = .off
        await rig.setup.answerUnlock()
        #expect(rig.setup.unlock.action == .accessibility)
        #expect(rig.setup.closingState == nil)
        rig.failsRead = true
        await rig.setup.answerUnlock()
        #expect(rig.setup.unlock.action == .retry)
        await rig.setup.leaveUnlockOff()
        #expect(rig.writes.isEmpty && rig.unregisterCount == 0)
        #expect(rig.setup.closingState != nil)
    }
}
