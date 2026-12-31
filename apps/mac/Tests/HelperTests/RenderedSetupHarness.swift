import AppKit
import ApplicationServices
import LifeAppCore
import LifeAppWire
import LifeWire
import Testing
import Wire
@testable import LifeApp

@MainActor
internal enum RenderedSetupHarness {
    internal static let launchAppOnce: Void = {
        let app: NSApplication = .shared
        app.setActivationPolicy(.prohibited)
        app.finishLaunching()
        let appAX: AXUIElement = AXUIElementCreateApplication(getpid())
        _ = AXUIElementSetAttributeValue(appAX, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    }()

    private static var wireFixturesDir: URL {
        URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../fixtures/wire/life").standardized
    }

    internal static func makeInfo(
        started: Bool, paired: Bool, aiOverview: [String: Any]? = nil, fullDiskAccess: Bool? = true,
        transcriptionStatus: String? = nil, merging extra: [String: Any] = [:]
    ) throws -> Info {
        let raw: Data = try Data(contentsOf: wireFixturesDir.appending(path: "life_app.json"))
        var obj: [String: Any] = try #require(JSONSerialization.jsonObject(with: raw) as? [String: Any])
        obj["started"] = started
        obj["phonePaired"] = paired
        if let fullDiskAccess {
            obj["fullDiskAccess"] = fullDiskAccess
        } else {
            obj["fullDiskAccess"] = NSNull()
        }
        if let transcriptionStatus { obj["transcriptionStatus"] = transcriptionStatus }
        obj["supervised"] = []
        obj["status"] = ["key": "made-up", "url": "http://invalid.test/"]
        if let aiOverview { obj["aiOverview"] = aiOverview }
        obj.merge(extra) { _, new in new }
        let encoded: Data = try JSONSerialization.data(withJSONObject: obj)
        return try JSONDecoder.wire.decode(Info.self, from: encoded)
    }

    internal static func makeIntegration(
        id: String, name: String, state: String, overrides: [String: Any]
    ) throws -> Integration {
        let raw: Data = try Data(contentsOf: wireFixturesDir.appending(path: "read_integrations.json"))
        let list: [[String: Any]] = try #require(JSONSerialization.jsonObject(with: raw) as? [[String: Any]])
        var obj: [String: Any] = try #require(list.first { ($0["id"] as? String) == "source:notes" } ?? list.first)
        obj["id"] = id
        obj["name"] = name
        obj["state"] = state
        for (key, value) in overrides {
            obj[key] = value
        }
        let encoded: Data = try JSONSerialization.data(withJSONObject: obj)
        return try JSONDecoder.wire.decode(Integration.self, from: encoded)
    }

    internal static func makeSupervisor(
        info: Info, integrations: @autoclosure @escaping @MainActor () -> [Integration]
    ) -> Supervisor {
        Supervisor(
            readInfo: { .success(info) },
            process: { _ in Process() },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success(integrations()) },
            readHandoffs: { _, _, waitMs in
                if waitMs > 0 { try? await Task.sleep(for: .milliseconds(waitMs)) }
                return .success(ComputerHandoffsReply(handoffs: [], version: "0"))
            },
            handoffDelay: { _ in
                // instant in tests
            },
            runProcess: { _ in
                // no real child process spawned in rendered UI tests
            })
    }

    internal static func makeHost(
        defaults: UserDefaults,
        progress: SetupProgress = SetupProgress { _ in (0, "", "") },
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        stream: @escaping @MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32 = { _, _ in 0 },
        computer: @escaping @MainActor () async -> Result<Computer, HelperReadFailure> = { .failure(.unreachable) },
        languageMode: @escaping @MainActor ([String], Bool) async -> Result<LanguageMode, HelperReadFailure> = { _, _ in
            .failure(.unreachable)
        },
        playClip: @escaping @MainActor (Data?) -> Bool = { _ in true },
        unlockDaemonStatus: @escaping @MainActor () -> UnlockDaemonStatus = { .notFound },
        unlockAccess: PermissionState = .off,
        run: @escaping @MainActor ([String], String?) async -> SetupHost.Ran
    ) -> SetupHost {
        SetupHost(
            progress: progress,
            run: run,
            stream: stream,
            computer: computer,
            languageMode: languageMode,
            icloudAccounts: { "" },
            open: { _ in
                // no browser opened in tests
            },
            activate: {
                // activation verified via SetupWindow.activate
            },
            closeWindow: {
                // window close verified directly
            },
            signIn: { _, _, _, _ in
                // bridge sign-in verified separately
            },
            qrImage: { QR.image($0) },
            defaults: defaults,
            sleep: sleep,
            playClip: playClip,
            unlockDaemonStatus: unlockDaemonStatus,
            readPermissions: { _ in PermissionsSnapshot(states: [.accessibility: unlockAccess]) })
    }

    internal static func accessibilityTree(of root: AnyObject) -> [AnyObject] {
        var result: [AnyObject] = [root]
        var queue: [AnyObject] = [root]
        var index: Int = 0
        while index < queue.count {
            let current: AnyObject = queue[index]
            index += 1
            var children: [Any] = []
            if let accChildren = current.accessibilityChildren?() {
                children.append(contentsOf: accChildren)
            }
            if let view = current as? NSView {
                children.append(contentsOf: view.subviews)
            }
            for child in children {
                let object: AnyObject = child as AnyObject
                if !result.contains(where: { $0 === object }) {
                    result.append(object)
                    queue.append(object)
                }
            }
        }
        return result
    }

    internal static func findButton(named title: String, in root: NSView) -> AnyObject? {
        for element in accessibilityTree(of: root) {
            let role: NSAccessibility.Role? = element.accessibilityRole?()
            guard role == .button else { continue }
            let label: String = element.accessibilityLabel?() ?? ""
            let buttonTitle: String = element.accessibilityTitle?() ?? ""
            if label == title || buttonTitle == title {
                return element
            }
        }
        return nil
    }

    internal static func allVisibleText(in root: NSView) -> [String] {
        var texts: [String] = []
        for element in accessibilityTree(of: root) {
            if element.accessibilityRole?() == .staticText,
                let value: String = element.accessibilityValue?(), !value.isEmpty
            {
                texts.append(value)
            }
            if let label = element.accessibilityLabel?(), !label.isEmpty {
                texts.append(label)
            }
            if let title = element.accessibilityTitle?(), !title.isEmpty {
                texts.append(title)
            }
        }
        return texts
    }

    internal static func pump(_ host: NSView) async {
        host.window?.layoutIfNeeded()
        host.layoutSubtreeIfNeeded()
        host.displayIfNeeded()
        _ = host.accessibilityHitTest(NSPoint(x: host.bounds.midX, y: host.bounds.midY))
        // Several short turns, not one long one: work that hops between actors gets on even on a busy Mac.
        for _ in 0..<4 {
            await Task.yield()
            try? await Task.sleep(for: .milliseconds(20))
        }
        host.window?.layoutIfNeeded()
        host.layoutSubtreeIfNeeded()
        host.displayIfNeeded()
    }

    internal static func savePNG(of view: NSView, to url: URL) throws {
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: rep)
        let data = try #require(rep.representation(using: .png, properties: [:]))
        try data.write(to: url)
    }
}

extension MenuBar {
    /// The menu with nothing behind its two window rows.
    internal static func made(
        _ supervisor: Supervisor,
        openLife: @escaping () -> Void = {
            // no window in tests
        }
    ) -> MenuBar {
        StorageState.shared.isOpen = true
        return MenuBar(
            supervisor: supervisor, updates: nil, openLife: openLife,
            quit: {
                // tests never quit
            })
    }
}
