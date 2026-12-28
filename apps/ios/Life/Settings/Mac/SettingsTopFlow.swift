import Foundation
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI
import UIKit
import WebKit

/// Animated read-only Overview flow map at the top of SettingsHome on Mac.
/// Loads the real shared `overview-map.js` + `overview-draw.js` + `overview.css` + `tokens.css` from the app bundle
/// via a custom scheme handler (zero loopback fetches, zero `lifeHost` dependency) and feeds `life.readLiveFlow(for:)`
/// snapshots over `evaluateJavaScript` so local host Macs and remote satellite Macs behave identically.
struct SettingsTopFlow: View {
    @Environment(LifeStore.self) private var life
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var colorScheme
    @State private var flow: LiveFlow?
    @State private var failed = false
    @State private var height: CGFloat = 420

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if failed {
                Text("Live activity is unavailable. Trying again shortly.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
            if let flow {
                OverviewFlowWebView(flow: flow, colorScheme: colorScheme, height: $height)
                    .frame(maxWidth: .infinity)
                    .frame(height: max(220, height))
                    .clipShape(.rect(cornerRadius: Metrics.Settings.tileRadius))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(summary(for: flow))
            } else if !failed {
                PageLoading().frame(maxWidth: .infinity).frame(height: Metrics.listRow)
            }
        }
        .onChange(of: life.pairedLife?.generation) {
            flow = nil
            failed = false
        }
        .task(id: phase != .background ? life.pairedLife : nil) { await refreshFlow() }
    }

    private func summary(for flow: LiveFlow) -> String {
        let broken = (flow.sources + [flow.computer] + flow.life).filter { $0.health == .broken }.count
        if broken > 0 {
            return "Live activity overview for \(flow.computer.name), \(broken) needing attention"
        }
        return "Live activity overview for \(flow.computer.name)"
    }

    private func refreshFlow() async {
        guard phase != .background else { return }
        guard let paired = life.pairedLife else {
            flow = nil
            failed = true
            return
        }
        while !Task.isCancelled {
            let next = await life.readLiveFlow(for: paired.target)
            guard !Task.isCancelled, life.pairedLife == paired else { return }
            failed = next == nil
            if let next { flow = next }
            do {
                try await Task.sleep(for: .seconds(15))
            } catch {
                return
            }
        }
    }
}

private struct OverviewFlowWebView: UIViewRepresentable {
    let flow: LiveFlow
    let colorScheme: ColorScheme
    @Binding var height: CGFloat

    func makeCoordinator() -> Coordinator { Coordinator(height: $height) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(OverviewBundleSchemeHandler(), forURLScheme: OverviewBundleSchemeHandler.scheme)
        config.userContentController.add(context.coordinator, name: Coordinator.heightMessage)
        config.userContentController.add(context.coordinator, name: Coordinator.readyMessage)

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.backgroundColor = .clear
        webView.overrideUserInterfaceStyle = colorScheme == .dark ? .dark : .light

        context.coordinator.webView = webView
        context.coordinator.latestFlow = flow
        if let url = URL(string: "\(OverviewBundleSchemeHandler.scheme)://app/index.html") {
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        let style: UIUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        if webView.overrideUserInterfaceStyle != style {
            webView.overrideUserInterfaceStyle = style
        }
        context.coordinator.push(flow)
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: Coordinator.heightMessage)
        webView.configuration.userContentController.removeScriptMessageHandler(forName: Coordinator.readyMessage)
        webView.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        static let heightMessage = "flowHeight"
        static let readyMessage = "flowReady"

        @Binding var height: CGFloat
        weak var webView: WKWebView?
        var latestFlow: LiveFlow?
        private var isReady = false

        init(height: Binding<CGFloat>) {
            _height = height
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation?) {
            if isReady, let latestFlow { push(latestFlow) }
        }

        func push(_ flow: LiveFlow) {
            latestFlow = flow
            guard isReady, let webView else { return }
            let json: String
            do {
                let data = try JSONEncoder().encode(flow)
                guard let encoded = String(data: data, encoding: .utf8) else { return }
                json = encoded
            } catch {
                return
            }
            webView.evaluateJavaScript("window.__updateFlow && window.__updateFlow(\(json));")
        }

        func userContentController(
            _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
        ) {
            if message.name == Self.readyMessage {
                isReady = true
                if let latestFlow { push(latestFlow) }
                return
            }
            guard message.name == Self.heightMessage, let raw = message.body as? Double else { return }
            let next = CGFloat(raw)
            if abs(height - next) > 1 {
                height = next
            }
        }
    }
}

private final class OverviewBundleSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "life-overview"

    private static let indexHTML = """
        <!doctype html>
        <html lang="en">
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <link rel="stylesheet" href="/tokens.css">
        <link rel="stylesheet" href="/overview.css">
        <style>
        html, body { height: auto; background: transparent; overflow: hidden; }
        body { padding: 0; margin: 0; }
        button { cursor: default; pointer-events: none; }
        /* Override overview.css @media (max-width: 860px) narrow-stacking so the 720 pt column keeps the 3-column animated flow. */
        .map {
          display: grid;
          grid-template-columns: minmax(186px, 232px) 1fr minmax(168px, 198px);
          align-items: center;
          min-height: 0;
          margin-top: 0;
          padding: 8px 4px 36px;
        }
        .lines { display: block; }
        .side { max-width: none; }
        .out { margin-top: 0; }
        .hub {
          display: block;
          justify-self: center;
          margin: 0;
        }
        .hub > span {
          position: absolute;
          top: 100%;
          left: 50%;
          margin-top: 10px;
          transform: translateX(-50%);
        }
        .hub .mark {
          width: 76px;
          height: 76px;
          border-radius: var(--panel-radius);
        }
        .hub .l {
          width: calc(45px * var(--mark-scale));
          height: calc(45px * var(--mark-scale));
        }
        .trib {
          left: 44%;
          bottom: 4px;
          transform: translateX(-50%);
        }
        </style>
        </head>
        <body>
        <div id="root" inert></div>
        <script type="module">
        import { createMap } from "/overview-map.js";
        const map = createMap(() => {});
        const root = document.getElementById("root");
        root.append(map.el);
        let prevArrived = null;
        function reportHeight() {
          const rect = map.el.getBoundingClientRect();
          if (rect.height > 0 && window.webkit?.messageHandlers?.flowHeight) {
            window.webkit.messageHandlers.flowHeight.postMessage(Math.ceil(rect.height));
          }
        }
        new ResizeObserver(reportHeight).observe(map.el);
        const withStatus = (node) => ({ ...node, status: node.line });
        window.__updateFlow = (flow) => {
          const sat = flow.satellite
            ? {
                line: "",
                state: "awake",
                ...flow.satellite,
                status: flow.satellite.line ?? "",
              }
            : null;
          map.draw(
            {
              ...flow,
              computer: withStatus(flow.computer),
              sources: flow.sources.map(withStatus),
              life: flow.life.map(withStatus),
              satellite: sat,
            },
            undefined
          );
          const next = new Map();
          for (const node of flow.sources) {
            next.set(node.id, node.arrived);
            if (prevArrived !== null) {
              const before = prevArrived.get(node.id);
              if (before !== undefined && node.arrived > before) {
                map.arrive(node.id);
              }
            }
          }
          prevArrived = next;
          requestAnimationFrame(reportHeight);
        };
        window.webkit?.messageHandlers?.flowReady?.postMessage(true);
        </script>
        </body>
        </html>
        """

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let path = url.path
        if path == "/" || path == "/index.html" {
            respond(urlSchemeTask, url: url, data: Data(Self.indexHTML.utf8), mimeType: "text/html")
            return
        }
        if path == "/DMSans.ttf", let fontURL = Bundle.main.url(forResource: "DMSans", withExtension: "ttf") {
            do {
                let data = try Data(contentsOf: fontURL)
                respond(urlSchemeTask, url: url, data: data, mimeType: "font/ttf")
            } catch {
                urlSchemeTask.didFailWithError(error)
            }
            return
        }
        let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
        let relative = trimmed.split(separator: "/").map(String.init)
        guard !relative.isEmpty, !relative.contains(".."),
            let base = Bundle.main.resourceURL?.appendingPathComponent("overview", isDirectory: true)
        else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let fileURL = relative.reduce(base) { $0.appendingPathComponent($1) }
        var data: Data
        do {
            data = try Data(contentsOf: fileURL)
        } catch {
            urlSchemeTask.didFailWithError(error)
            return
        }
        // Strip external Google Fonts @import from tokens.css so WKWebView makes zero network requests.
        if path == "/tokens.css", var css = String(data: data, encoding: .utf8) {
            css = css.replacingOccurrences(
                of: #"@import\s+url\([^)]*\);\s*"#, with: "", options: .regularExpression)
            data = Data(css.utf8)
        }
        respond(urlSchemeTask, url: url, data: data, mimeType: Self.mimeType(for: fileURL.pathExtension))
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}

    private func respond(_ task: any WKURLSchemeTask, url: URL, data: Data, mimeType: String) {
        let response = URLResponse(
            url: url, mimeType: mimeType, expectedContentLength: data.count,
            textEncodingName: mimeType.hasPrefix("text/") || mimeType.contains("javascript") ? "utf-8" : nil)
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "js": "application/javascript"
        case "css": "text/css"
        case "svg": "image/svg+xml"
        case "png": "image/png"
        case "ttf": "font/ttf"
        default: "application/octet-stream"
        }
    }
}
