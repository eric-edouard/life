import Foundation
import LifeAppWire
import LifeWire
import Testing
import Wire

@testable import LifeAppCore

/// Focused regressions for plan/2026-12-29-onboarding-handoff.md (including revision 3) using the full
/// desktop-first catalog (`FIRST_RUN_PAGES`).
@MainActor @Suite struct OnboardingHandoffTests {
    private static let handoffFirstRunPages = [
        "computer", "permissions", "ai", "computer_screen", "sources", "messaging", "far", "backup", "pair", "unlock",
    ]

    private static func handoffInfo(
        started: Bool = true,
        paired: Bool = false,
        fullDiskAccess: Bool? = true,
        backupKeyUnsaved: Bool = false,
        backupKeyWaitsForPhone: Bool = false,
        aiOverview: [String: Any]? = nil
    ) throws -> Info {
        let file = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../fixtures/wire/life/life_app.json").standardized
        let raw = try Data(contentsOf: file)
        var obj = try #require(JSONSerialization.jsonObject(with: raw) as? [String: Any])
        obj["started"] = started
        obj["phonePaired"] = paired
        if let fullDiskAccess {
            obj["fullDiskAccess"] = fullDiskAccess
        } else {
            obj["fullDiskAccess"] = NSNull()
        }
        obj["backupKeyUnsaved"] = backupKeyUnsaved
        obj["backupKeyWaitsForPhone"] = backupKeyWaitsForPhone
        obj["supervised"] = []
        obj["status"] = ["url": "http://invalid.test/", "key": "made-up"]
        if let aiOverview {
            let base = obj["aiOverview"] as? [String: Any] ?? [:]
            obj["aiOverview"] = base.merging(aiOverview) { _, new in new }
        }
        var setupObj = try #require(obj["setup"] as? [String: Any])
        setupObj["firstRunPages"] = Self.handoffFirstRunPages
        obj["setup"] = setupObj
        let data = try JSONSerialization.data(withJSONObject: obj)
        return try JSONDecoder.wire.decode(Info.self, from: data)
    }

    private static func workingAI(state: String = "working", picked: String? = nil, choices: [[String: Any]]? = nil)
        throws -> Integration
    {
        let defaultChoices: [[String: Any]] = [
            ["label": "The last 3 months", "from": "2026-09-29", "hours": 3, "usd": 4, "pick": false],
            ["label": "The last year", "from": "2025-12-29", "hours": 10, "usd": 12, "pick": true],
        ]
        var far: [String: Any] = ["choices": choices ?? defaultChoices]
        if let picked { far["picked"] = picked }
        let json: [String: Any] = [
            "id": "ai",
            "group": "ai",
            "name": "OpenRouter",
            "icon": "openrouter",
            "privacy": "Zero retention",
            "state": state,
            "requirements": [],
            "howFarBack": far,
        ]
        return try JSONDecoder.wire.decode(Integration.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private static func workingWhatsApp() throws -> Integration {
        try fixtureIntegration(
            "network:telegram",
            ["id": "network:whatsapp", "state": "working", "bridgeLinked": true, "requirements": []])
    }

    @Test(
        "handoff-first-run-order-dots-and-skip-apps: groups sources+messaging under one dot and Set up later bypasses to Backup"
    )
    func firstRunOrderGroupedDotAndSkipApps() async throws {
        let replay = try Replay(started: true, paired: false)
        defer { replay.supervisor.stop() }
        replay.info = try Self.handoffInfo(started: true, paired: false)
        replay.integrations = [try Self.workingAI(), try Self.workingWhatsApp()]
        replay.defaults.set("sources", forKey: Setup.keptStep)
        let setup = replay.setup()
        defer { setup.pause() }
        await setup.refresh()

        #expect(setup.step == .sources)
        // Sources and messaging share one progress dot.
        #expect(setup.progressSteps == [.computer, .computerScreen, .sources, .far, .backup, .pair])
        #expect(setup.sourcesAnswer == "Continue")

        // Continue with no local sources still reaches chats (messaging).
        await setup.connectOrAdvance()
        #expect(setup.step == .messaging)
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "messaging")
        #expect(setup.progressSteps == [.computer, .computerScreen, .sources, .far, .backup, .pair])

        // Going back to sources and tapping Set up later bypasses Messaging and History straight to Backup.
        setup.back()
        #expect(setup.step == .sources)
        setup.skipAppsToBackup()
        #expect(setup.step == .backup)
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "backup")
    }

    @Test(
        "handoff-init-cursor: pre-init cursor ignored on failure, enters Screen on deferred AI, returns to AI on interrupted sign-in"
    )
    func preInitCursorAcrossTermination() async throws {
        // 1. Failed fresh init: keptStep was pre-recorded as "computer_screen", ignored until started == true.
        let failed = try Replay(started: false, paired: false)
        defer { failed.supervisor.stop() }
        failed.info = try Self.handoffInfo(started: false, paired: false)
        failed.replies["init --name Ada --engine later --language English --never-sleep false"] = (1, "", "disk full")
        let setupFail = failed.setup(step: .ai)
        defer { setupFail.pause() }
        await setupFail.refresh()
        setupFail.name = "Ada"
        setupFail.confirmYou()
        await setupFail.startWithoutAI()
        #expect(failed.defaults.string(forKey: Setup.keptStep) == "computer_screen")
        #expect(setupFail.step == .ai)

        // Relaunch while still started == false ignores that post-init cursor and resumes at .ai.
        let relaunchedFail = failed.setup()
        defer { relaunchedFail.pause() }
        await relaunchedFail.refresh()
        #expect(relaunchedFail.step == .ai)

        // 2. Deliberate AI deferral (init --engine later succeeded) enters Screen, never Pair.
        let deferred = try Replay(started: false, paired: false)
        defer { deferred.supervisor.stop() }
        deferred.info = try Self.handoffInfo(started: false, paired: false)
        let startedDeferred = try Self.handoffInfo(
            started: true, paired: false,
            aiOverview: ["memory": ["provider": "Not set up"], "agents": ["configured": "Off", "effective": "Off"]])
        deferred.holdRun = { [weak deferred] args in
            if args.first == "init" { deferred?.info = startedDeferred }
        }
        let setupDefer = deferred.setup(step: .ai)
        defer { setupDefer.pause() }
        await setupDefer.refresh()
        setupDefer.name = "Ada"
        setupDefer.confirmYou()
        await setupDefer.startWithoutAI()
        #expect(setupDefer.step == .computerScreen)
        #expect(deferred.defaults.string(forKey: Setup.keptStep) == "computer_screen")

        // Relaunch after deliberate deferral resumes at Screen (no Pair jump).
        let relaunchedDefer = deferred.setup()
        defer { relaunchedDefer.pause() }
        await relaunchedDefer.refresh()
        #expect(relaunchedDefer.step == .computerScreen)

        // 3. Interrupted provider sign-in (started == true, aiDeferred != true, provider waitingOnUser)
        // returns to .ai instead of converting failure into deferral, and lets user defer without repeating init.
        let interrupted = try Replay(started: true, paired: false)
        defer { interrupted.supervisor.stop() }
        interrupted.info = try Self.handoffInfo(started: true, paired: false)
        interrupted.integrations = [try fixtureIntegration("ai", ["state": "waiting_on_user"])]
        interrupted.replies["settings"] = (0, #"{"engine":"claude","sources":[]}"#, "")
        interrupted.defaults.set("sources", forKey: Setup.keptStep)
        let relaunchedInterrupted = interrupted.setup()
        defer { relaunchedInterrupted.pause() }
        await relaunchedInterrupted.refresh()
        await relaunchedInterrupted.readSettings(refreshVoice: false)
        #expect(relaunchedInterrupted.step == .ai)
        #expect(relaunchedInterrupted.canDeferAISetup)

        relaunchedInterrupted.deferAISetup()
        #expect(relaunchedInterrupted.step == .computerScreen)
        #expect(!interrupted.ran.contains { $0.first == "init" })
    }

    @Test(
        "handoff-resume-and-explicit-detours: explicit visits preserve first-run cursor, standalone visits end cleanly")
    func explicitDetoursPreserveFirstRunCursorAndEndCleanly() async throws {
        let replay = try Replay(started: true, paired: false)
        defer { replay.supervisor.stop() }
        replay.info = try Self.handoffInfo(started: true, paired: false)
        replay.integrations = [try Self.workingAI(), try Self.workingWhatsApp()]
        replay.defaults.set("messaging", forKey: Setup.keptStep)

        let setup = replay.setup()
        defer { setup.pause() }
        await setup.refresh()
        #expect(setup.step == .messaging)

        // Explicit detour to standalone Backup: ends by itself, never reaches Pair, preserves keptStep & reachedEnd.
        setup.openPage("backup")
        #expect(setup.step == .backup && !setup.canGoBack && setup.progressSteps.isEmpty)
        setup.advance()
        #expect(setup.closingState == .pairLater)
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "messaging")
        #expect(!replay.defaults.bool(forKey: Setup.reachedEnd))

        // Explicit detour to standalone Connect apps: sources -> messaging -> far -> end (never reaches backup/pair).
        setup.openPage("sources")
        #expect(setup.step == .sources && !setup.canGoBack && setup.progressSteps == [.sources, .far])
        setup.advance()
        #expect(setup.step == .messaging && setup.canGoBack && setup.progressSteps == [.sources, .far])
        setup.advance()
        #expect(setup.step == .far && setup.canGoBack && setup.progressSteps == [.sources, .far])
        setup.advance()
        #expect(setup.closingState == .pairLater)
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "messaging")
        #expect(!replay.defaults.bool(forKey: Setup.reachedEnd))

        // Menu / automatic reopen resumes first-run at messaging (not Pair, not overwritten by detours).
        setup.openPage(nil)
        #expect(setup.step == .messaging && setup.closingState == nil)
        #expect(Setup.startPage(replay.info, in: replay.defaults) == .messaging)

        for saved in ["computer", "permissions"] {
            replay.defaults.set(saved, forKey: Setup.keptStep)
            setup.openPage(nil)
            #expect(setup.step != .pair)
        }

        // Upgraded started install with no cursor preserves prior behavior without replaying Apps.
        replay.defaults.removeObject(forKey: Setup.keptStep)
        #expect(Setup.startPage(replay.info, in: replay.defaults) == .pair)
        setup.openPage(nil)
        #expect(setup.step == .pair)
    }

    @Test("History survives a restart while AI reconnects without authorizing stale estimates")
    func resumeHistoryWhileReconnecting() async throws {
        let replay = try Replay(started: true, paired: false)
        defer { replay.supervisor.stop() }
        replay.info = try Self.handoffInfo(started: true, paired: false)
        replay.defaults.set("far", forKey: Setup.keptStep)
        replay.integrations = [try Self.workingAI(state: "connecting"), try Self.workingWhatsApp()]
        let setup = replay.setup()
        defer { setup.pause() }
        await setup.refresh()
        setup.openPage(nil)
        #expect(setup.step == .far)
        setup.select(far: "2025-12-29")
        #expect(setup.farPicked == nil)
        #expect(setup.farAnswer == nil)
        await setup.submitFar()
        #expect(setup.step == .far)
        replay.integrations = [try Self.workingAI(), try Self.workingWhatsApp()]
        await setup.refresh()
        #expect(setup.step == .far && setup.isFarEligible)
        replay.integrations = [try Self.workingAI(picked: "2025-12-29"), try Self.workingWhatsApp()]
        await setup.refresh()
        #expect(setup.step == .backup)
    }

    @Test(
        "handoff-ai-redirect-and-history-guards: deferred AI opens provider setup, checked box is not input, paid choice requires explicit pick"
    )
    func aiRedirectAndHistoryGuards() async throws {
        let replay = try Replay(started: true, paired: true)
        defer { replay.supervisor.stop() }
        replay.info = try Self.handoffInfo(
            started: true, paired: true,
            aiOverview: ["memory": ["provider": "Not set up"], "agents": ["configured": "Off", "effective": "Off"]])
        let notesOff = try fixtureIntegration("source:notes", ["state": "off"])
        replay.integrations = [try Self.workingAI(), notesOff]
        replay.replies["settings"] = (0, #"{"aiDeferred":true,"sources":[]}"#, "")

        let setup = replay.setup()
        defer { setup.pause() }
        await setup.refresh()
        await setup.readSettings(refreshVoice: false)

        // Deferred Memory AI opens provider setup (.ai), never redirecting to .agents.
        setup.openPage("ai")
        #expect(setup.step == .ai)

        // Ticking a box does NOT make History eligible; deferred AI also makes History ineligible.
        setup.toggle(notesOff)
        #expect(!setup.hasReadableConnectedInput)
        #expect(!setup.isFarEligible)

        // Access Life couldn't check is no readable input.
        replay.integrations = [
            try Self.workingAI(),
            try fixtureIntegration(
                "source:notes",
                [
                    "state": "connecting",
                    "requirements": [
                        ["kind": "permission", "check": "full_disk_access", "done": false, "isUnread": true]
                    ],
                ]),
        ]
        await setup.refresh()
        #expect(!setup.hasReadableConnectedInput)

        // Once AI is enabled and a chat integration is working, History becomes eligible and explicit AI advances to History.
        replay.info = try Self.handoffInfo(started: true, paired: true)
        replay.replies["settings"] = (0, #"{"engine":"openrouter","sources":[]}"#, "")
        replay.integrations = [try Self.workingAI(), try Self.workingWhatsApp()]
        await setup.refresh()
        await setup.readSettings(refreshVoice: false)
        #expect(setup.hasReadableConnectedInput)
        #expect(setup.isFarEligible)

        // Explicit AI setup advances into History once AI is enabled with usable input.
        setup.advance()
        #expect(setup.step == .far)

        // Paid choice (usd != nil) is never pre-selected without explicit user selection.
        #expect(setup.farPicked == nil)
        #expect(setup.farAnswer == nil)
        setup.select(far: "2025-12-29")
        #expect(setup.farPicked?.from == "2025-12-29")
        #expect(setup.farAnswer != nil)

        // Configured working Memory AI redirects explicit "ai" to .agents.
        setup.openPage("ai")
        #expect(setup.step == .agents)
    }

    @Test(
        "handoff-backup-autoskip-and-key-recovery: empty cloud folders skip in first-run only, recovery continues first-run or closes Settings"
    )
    func backupAutoSkipAndKeyRecovery() async throws {
        // 1. Confirmed absence of cloud folders auto-skips Backup in first-run, keeps empty state in Settings.
        let firstRun = try Replay(started: true, paired: false)
        defer { firstRun.supervisor.stop() }
        firstRun.info = try Self.handoffInfo(started: true, paired: false)
        firstRun.defaults.set("backup", forKey: Setup.keptStep)
        firstRun.replies["backup folders"] = (1, "", "denied")
        let s1 = firstRun.setup()
        defer { s1.pause() }
        await s1.refresh()
        #expect(s1.step == .backup)
        // Unknown discovery does not auto-skip.
        await s1.readFolders()
        #expect(s1.step == .backup && s1.backupWhy != nil)
        // Confirmed empty skips automatically to Pair.
        firstRun.replies["backup folders"] = (0, "[]", "")
        await s1.readFolders()
        #expect(s1.step == .pair && firstRun.defaults.string(forKey: Setup.keptStep) == "pair")

        let previous = try #require(s1.live.dropLast().last)
        #expect(previous != .backup)
        s1.back()
        #expect(s1.step == previous)

        // On restart at Pair the folder list is unknown until Back opens Backup.
        firstRun.defaults.set("pair", forKey: Setup.keptStep)
        let restarted = firstRun.setup()
        defer { restarted.pause() }
        await restarted.refresh()
        #expect(restarted.step == .pair)
        restarted.back()
        #expect(restarted.step == .backup)
        await restarted.readFolders()
        #expect(restarted.step == previous)

        // Settings explicit Backup keeps empty state.
        s1.openPage("backup")
        await s1.readFolders()
        #expect(s1.step == .backup && s1.folders.isEmpty && s1.closingState == nil)

        // 2. Kill with key visible then save on relaunch from first-run advances to Pair.
        let recFirst = try Replay(started: true, paired: false)
        defer { recFirst.supervisor.stop() }
        recFirst.info = try Self.handoffInfo(started: true, paired: false, backupKeyUnsaved: true)
        recFirst.defaults.set("backup", forKey: Setup.keptStep)
        recFirst.replies["backup unsaved-key"] = (0, "KEY-FIRST-RUN\n", "")
        let r1 = recFirst.setup()
        defer { r1.pause() }
        r1.openPage(nil)
        await r1.refresh()
        #expect(r1.step == .backup && r1.isRecoveringKey && r1.backupKey == "KEY-FIRST-RUN")
        #expect(!r1.canGoBack && r1.progressSteps.isEmpty)
        await r1.savedKey()
        #expect(r1.step == .pair && !r1.isRecoveringKey && r1.closingState == nil)
        #expect(recFirst.defaults.string(forKey: Setup.keptStep) == "pair")

        // 3. Kill with key visible then save on relaunch from completed Settings closes cleanly (never jumps to Pair).
        let recSettings = try Replay(started: true, paired: true)
        defer { recSettings.supervisor.stop() }
        recSettings.info = try Self.handoffInfo(started: true, paired: true, backupKeyUnsaved: true)
        recSettings.replies["backup unsaved-key"] = (0, "KEY-SETTINGS\n", "")
        let r2 = recSettings.setup()
        defer { r2.pause() }
        r2.openPage(nil)
        await r2.refresh()
        #expect(r2.step == .backup && r2.isRecoveringKey && r2.backupKey == "KEY-SETTINGS")
        await r2.savedKey()
        #expect(r2.closingState == .connected && !r2.isRecoveringKey)

        // 4. Stale/cached false cannot clear a newly minted key; observed pending -> cleared releases key and update hold.
        let pending = try Replay(started: true, paired: false)
        defer { pending.supervisor.stop() }
        pending.info = try Self.handoffInfo(started: true, paired: false, backupKeyUnsaved: false)
        pending.defaults.set("backup", forKey: Setup.keptStep)
        pending.replies["backup folders"] = (0, #"[{"name":"iCloud Drive","path":"/fake/icloud"}]"#, "")
        pending.replies["backup start /fake/icloud --until-paired"] = (0, "FRESH-KEY-123\n", "")
        let r3 = pending.setup()
        defer { r3.pause() }
        await r3.refresh()
        await r3.readFolders()
        r3.select(folder: try #require(r3.folders.first))
        await r3.startBackup()
        #expect(r3.backupKey == "FRESH-KEY-123" && pending.supervisor.isRecoveryKeyWaiting)
        // Cached/stale false on refresh must NOT clear the newly minted key.
        await r3.refresh()
        #expect(r3.backupKey == "FRESH-KEY-123" && pending.supervisor.isRecoveryKeyWaiting)
        // Once authoritative pending == true is observed, subsequent cleared == false releases key and hold.
        pending.info = try Self.handoffInfo(started: true, paired: false, backupKeyUnsaved: true)
        await r3.refresh()
        #expect(r3.backupKey == "FRESH-KEY-123")
        pending.info = try Self.handoffInfo(started: true, paired: false, backupKeyUnsaved: false)
        await r3.refresh()
        #expect(r3.backupKey == nil && !pending.supervisor.isRecoveryKeyWaiting && r3.step == .pair)
    }

    @Test(
        "handoff-key-waits-for-phone: a first-run backup goes on to Pair with no key page; Pair later shows it, then ends"
    )
    func keyWaitsForThePhone() async throws {
        func started() async throws -> (Replay, Setup) {
            let replay = try Replay(started: true, paired: false)
            replay.info = try Self.handoffInfo(started: true, paired: false)
            replay.defaults.set("backup", forKey: Setup.keptStep)
            replay.replies["backup folders"] = (0, #"[{"name":"iCloud Drive","path":"/fake/icloud"}]"#, "")
            replay.replies["backup start /fake/icloud --until-paired"] = (0, "\n", "")
            let setup = replay.setup()
            await setup.refresh()
            await setup.readFolders()
            setup.select(folder: try #require(setup.folders.first))
            await setup.startBackup()
            #expect(setup.step == .pair && setup.backupKey == nil && !setup.isRecoveringKey)
            replay.info = try Self.handoffInfo(started: true, paired: false, backupKeyWaitsForPhone: true)
            await setup.refresh()
            #expect(setup.step == .pair && !replay.ran.contains(["backup", "unsaved-key"]))
            return (replay, setup)
        }

        // A key that can't be read keeps him on Pair, told so; then it shows, and saving it ends setup.
        let (later, s1) = try await started()
        defer { later.supervisor.stop(); s1.pause() }
        later.replies["backup unsaved-key"] = (1, "", "made-up failure")
        s1.pairLater()
        try await eventually { s1.pairing.checkNote != nil }
        #expect(s1.step == .pair && s1.closingState == nil)
        later.replies["backup unsaved-key"] = (0, "MADE-UP-KEY\n", "")
        s1.pairLater()
        try await eventually { s1.backupKey == "MADE-UP-KEY" }
        #expect(s1.step == .backup && s1.closingState == nil)
        await s1.savedKey()
        #expect(s1.closingState == .pairLater && s1.backupKey == nil)

        // His phone pairs: no key page at all.
        let (paired, s2) = try await started()
        defer { paired.supervisor.stop(); s2.pause() }
        s2.pairing.enter()
        paired.info = try Self.handoffInfo(started: true, paired: true)
        await s2.refresh()
        #expect(s2.backupKey == nil && !s2.isRecoveringKey && !paired.ran.contains(["backup", "unsaved-key"]))

        // His phone pairs while the key is being read: that phone keeps it, and no page opens over the next step.
        let (during, s3) = try await started()
        defer { during.supervisor.stop(); s3.pause() }
        s3.pairing.enter()
        during.replies["backup unsaved-key"] = (0, "MADE-UP-KEY\n", "")
        let (gate, open) = AsyncStream<Void>.makeStream()
        var reads = 0
        during.holdRun = { args in
            guard args == ["backup", "unsaved-key"] else { return }
            reads += 1
            for await _ in gate { break }
        }
        s3.pairLater()
        try await eventually { reads == 1 }
        during.info = try Self.handoffInfo(started: true, paired: true)
        await s3.refresh()
        let next = s3.step
        open.yield()
        try await eventually { !s3.readingUnsavedKey }
        #expect(s3.backupKey == nil && !s3.isRecoveringKey && s3.step == next)

        // He stopped waiting, paired later and quit; the backup landed after: the next launch opens setup on its key.
        let left = try Replay(started: true, paired: false)
        defer { left.supervisor.stop() }
        left.info = try Self.handoffInfo(started: true, paired: false, backupKeyWaitsForPhone: true)
        #expect(!Setup.isKeyLeftBehind(left.info, in: left.defaults))
        left.defaults.set(true, forKey: Setup.reachedEnd)
        #expect(Setup.needsSetup(left.info, in: left.defaults))
        left.replies["backup unsaved-key"] = (0, "MADE-UP-KEY\n", "")
        let s4 = left.setup()
        defer { s4.pause() }
        s4.openPage(nil)
        await s4.refresh()
        #expect(s4.step == .backup && s4.backupKey == "MADE-UP-KEY")
    }

    @Test(
        "handoff-permission-return-origin: preserves first-run Access, first-run Apps, explicit Connect apps, and cancel"
    )
    func permissionReturnOriginsAcrossQuitAndReopen() async throws {
        // 1. First-run Apps (.sources) -> openFullDiskAccess() -> Quit & Reopen -> Done returns to first-run .sources.
        let firstRunApps = try Replay(started: true, paired: false)
        defer { firstRunApps.supervisor.stop() }
        firstRunApps.info = try Self.handoffInfo(started: true, paired: false, fullDiskAccess: false)
        firstRunApps.defaults.set("sources", forKey: Setup.keptStep)
        let s1 = firstRunApps.setup()
        defer { s1.pause() }
        await s1.refresh()
        #expect(s1.step == .sources)
        s1.openFullDiskAccess()
        #expect(s1.step == .permissions)
        await s1.enterPermissions()
        await s1.actOnPermission(.fullDiskAccess)
        #expect(firstRunApps.defaults.string(forKey: Setup.keptStep) == "sources")
        #expect(firstRunApps.defaults.string(forKey: Setup.returningPage) == "permissions")
        #expect(
            firstRunApps.defaults.string(forKey: Setup.returningOrigin)
                == PermissionReturnOrigin.firstRunSources.rawValue)

        let reopenedFirstRun = firstRunApps.setup()
        defer { reopenedFirstRun.pause() }
        await reopenedFirstRun.refresh()
        await reopenedFirstRun.enterPermissions()
        #expect(reopenedFirstRun.step == .permissions)
        #expect(firstRunApps.defaults.string(forKey: Setup.returningOrigin) == nil)
        reopenedFirstRun.completePermissions()
        #expect(reopenedFirstRun.step == .sources)
        // Continues as first-run (reaches messaging -> backup -> pair).
        reopenedFirstRun.advance()
        #expect(reopenedFirstRun.step == .messaging)
        reopenedFirstRun.advance()
        #expect(reopenedFirstRun.step == .backup)

        // 2. Explicit Connect apps -> openFullDiskAccess() -> Quit & Reopen -> Done returns to explicit Connect apps.
        let explicitApps = try Replay(started: true, paired: false)
        defer { explicitApps.supervisor.stop() }
        explicitApps.info = try Self.handoffInfo(started: true, paired: false, fullDiskAccess: false)
        explicitApps.defaults.set("pair", forKey: Setup.keptStep)
        let s2 = explicitApps.setup(step: .sources)
        defer { s2.pause() }
        await s2.refresh()
        s2.openFullDiskAccess()
        await s2.enterPermissions()
        await s2.actOnPermission(.fullDiskAccess)
        #expect(explicitApps.defaults.string(forKey: Setup.keptStep) == "pair")
        #expect(
            explicitApps.defaults.string(forKey: Setup.returningOrigin)
                == PermissionReturnOrigin.explicitSourceFlow.rawValue)

        let reopenedExplicit = explicitApps.setup()
        defer { reopenedExplicit.pause() }
        await reopenedExplicit.refresh()
        await reopenedExplicit.enterPermissions()
        reopenedExplicit.completePermissions()
        #expect(reopenedExplicit.step == .sources)
        reopenedExplicit.advance()
        #expect(reopenedExplicit.step == .messaging)
        reopenedExplicit.advance()
        // Explicit Connect apps ends without reaching Backup or Pair, and keptStep remains "pair".
        #expect(reopenedExplicit.closingState == .pairLater)
        #expect(explicitApps.defaults.string(forKey: Setup.keptStep) == "pair")

        // 3. Cancelled return consumes temporary record and preserves keptStep.
        reopenedExplicit.openPage("sources")
        reopenedExplicit.openFullDiskAccess()
        await reopenedExplicit.enterPermissions()
        await reopenedExplicit.actOnPermission(.fullDiskAccess)
        #expect(explicitApps.defaults.bool(forKey: Setup.returningFromSettings))
        reopenedExplicit.cancelSettingsReturn()
        #expect(!explicitApps.defaults.bool(forKey: Setup.returningFromSettings))
        #expect(explicitApps.defaults.string(forKey: Setup.returningPage) == nil)
        #expect(explicitApps.defaults.string(forKey: Setup.returningOrigin) == nil)
        #expect(explicitApps.defaults.string(forKey: Setup.keptStep) == "pair")
    }
}
