import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import Testing
import WebKit
@testable import LifeApp

/// Tests for the native Mac `OverviewWindow` hosting the shared `/overview` web page in a `WKWebView`.
@MainActor
@Suite("Overview window", .serialized)
internal struct OverviewWindowTests {
    private static func makeSupervisor(url: String = "http://127.0.0.1:4193/", key: String = "test-local-key")
        async throws
        -> Supervisor
    {
        let file = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../fixtures/wire/life/life_app.json").standardized
        var whole = try #require(
            JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        whole["started"] = true
        whole["status"] = ["key": key, "url": url]
        let info = try JSONDecoder.life().decode(Info.self, from: JSONSerialization.data(withJSONObject: whole))
        let supervisor = Supervisor(
            readInfo: { .success(info) },
            process: { _ in
                let process = Process()
                process.executableURL = URL(fileURLWithPath: "/usr/bin/true")
                return process
            },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success([]) })
        await supervisor.refresh()
        return supervisor
    }

    private static func noopActions() -> OverviewNativeActions {
        OverviewNativeActions(
            showSetup: { _ in },
            openExternal: { _ in },
            runHelper: { _ in Helper.CommandResult(code: 0, out: "", err: "") },
            signIn: { _, _, _, _ in },
            chooseRecordings: { nil },
            importRecordings: { _ in },
            retry: { _, _ in },
            onSurface: { _ in })
    }

    @Test(
        "overview-url-and-policy: builds loopback /overview URL with hash key and optional end notice; rejects non-loopback"
    )
    internal func urlAndPolicy() throws {
        let status = try JSONDecoder.life().decode(
            Status.self, from: Data(#"{"url":"http://127.0.0.1:4193/","key":"secret-key-123"}"#.utf8))
        let plain = try #require(OverviewWebPolicy.overviewURL(status: status))
        #expect(plain.absoluteString == "http://127.0.0.1:4193/overview#secret-key-123")

        let ended = try #require(OverviewWebPolicy.overviewURL(status: status, end: .pairLater))
        #expect(ended.absoluteString == "http://127.0.0.1:4193/overview?end=pairLater#secret-key-123")

        #expect(OverviewWebPolicy.isLoopback(URL(string: "http://127.0.0.1:4193/overview"), matching: plain))
        #expect(OverviewWebPolicy.isLoopback(URL(string: "http://localhost:4193/overview.js"), matching: plain))
        #expect(!OverviewWebPolicy.isLoopback(URL(string: "http://127.0.0.1:9999/overview"), matching: plain))
        #expect(!OverviewWebPolicy.isLoopback(URL(string: "https://example.com/overview"), matching: plain))
        #expect(!OverviewWebPolicy.isLoopback(URL(string: "file:///etc/passwd"), matching: plain))
        #expect(OverviewWebPolicy.isExternalWeb(URL(string: "https://example.com")))
        #expect(!OverviewWebPolicy.isExternalWeb(URL(string: "file:///etc/passwd")))
    }

    @Test("overview-webview-lifecycle: hosts shared web page in WKWebView and releases WebKit completely on close")
    internal func hostsSharedWebViewAndReleasesOnClose() async throws {
        RenderedSetupHarness.launchAppOnce
        OverviewWindow.activate = {}
        OverviewWindow.actionsOf = { _ in Self.noopActions() }
        defer {
            OverviewWindow.close()
            OverviewWindow.actionsOf = { .mac(supervisor: $0) }
        }

        weak var weakWebView: WKWebView?
        weak var weakBridge: OverviewWebBridge?

        do {
            let supervisor = try await Self.makeSupervisor()
            OverviewWindow.show(supervisor: supervisor)
            let window = try #require(OverviewWindow.window)
            let webView = try #require(OverviewWindow.webView)
            weakWebView = webView
            weakBridge = OverviewWindow.bridge

            #expect(window.contentView === webView)
            #expect(window.styleMask.contains(.resizable))
            #expect(
                OverviewWindow.bridge?.allowedOrigin?.absoluteString
                    == "http://127.0.0.1:4193/overview#test-local-key")
            #expect(OverviewWindow.currentSurface == "other")

            OverviewWindow.seen(false)
            OverviewWindow.close()
        }
        #expect(OverviewWindow.window == nil)
        #expect(OverviewWindow.webView == nil)
        #expect(OverviewWindow.bridge == nil)
        #expect(OverviewWindow.currentSurface == nil)

        await FakeOverview.eventually("WKWebView and bridge are released after close") {
            weakWebView == nil && weakBridge == nil
        }
    }

    @Test("overview-take-from-setup: reuses setup window, makes it resizable, and passes first-run end notice")
    internal func takesSetupWindowWithEndNotice() async throws {
        RenderedSetupHarness.launchAppOnce
        OverviewWindow.activate = {}
        OverviewWindow.actionsOf = { _ in Self.noopActions() }
        defer {
            OverviewWindow.close()
            OverviewWindow.actionsOf = { .mac(supervisor: $0) }
        }

        let supervisor = try await Self.makeSupervisor()
        let setupWindow = NSWindow.life(NSSize(width: 560, height: 640), resizable: false)
        OverviewWindow.take(setupWindow, supervisor: supervisor, end: .pairLater)

        #expect(OverviewWindow.window === setupWindow)
        #expect(setupWindow.styleMask.contains(.resizable))
        #expect(OverviewWindow.lastEndNotice == .pairLater)
        #expect(
            OverviewWindow.bridge?.allowedOrigin?.absoluteString
                == "http://127.0.0.1:4193/overview?end=pairLater#test-local-key")
    }

    @Test("overview-bridge-dispatch: routes native setup, permissions, sign-in, retry, and surface messages")
    internal func bridgeDispatchesNativeActions() async throws {
        var shownStep: String?
        var openedURL: URL?
        var helperArgs: [[String]] = []
        var signedInNetwork: String?
        var retriedPart: String?
        var surfaces: [String] = []

        let bridge = OverviewWebBridge(
            actions: OverviewNativeActions(
                showSetup: { shownStep = $0 },
                openExternal: { openedURL = $0 },
                runHelper: { args in
                    helperArgs.append(args)
                    return Helper.CommandResult(code: 0, out: "", err: "")
                },
                signIn: { network, _, _, done in
                    signedInNetwork = network
                    done()
                },
                chooseRecordings: { nil },
                importRecordings: { _ in },
                retry: { part, _ in retriedPart = part },
                onSurface: { surfaces.append($0) }),
            allowedOrigin: URL(string: "http://127.0.0.1:4193/overview"))

        bridge.handleMessage(["kind": "show_setup", "step": "backup"])
        #expect(shownStep == "backup")

        bridge.handleMessage(["kind": "permission", "permission": "full_disk_access"])
        #expect(openedURL?.absoluteString.contains("Privacy_AllFiles") == true)

        bridge.handleMessage(["kind": "permission", "permission": "screen_recording"])
        await FakeOverview.eventually("screen_recording asks helper") {
            helperArgs.contains(["computer-screen", "ask", "screen_recording"])
        }

        bridge.handleMessage(["kind": "sign_in", "network": "whatsapp", "title": "WhatsApp"])
        #expect(signedInNetwork == "whatsapp")

        bridge.handleMessage(["kind": "retry", "part": "voice", "node": "voice"])
        await FakeOverview.eventually("retry dispatches to supervisor") {
            retriedPart == "voice"
        }

        bridge.handleMessage(["kind": "surface", "surface": "activity"])
        bridge.handleMessage(["kind": "surface", "surface": "settings"])
        bridge.handleMessage(["kind": "surface", "surface": "ignored"])
        #expect(surfaces == ["activity", "settings"])
    }
}
