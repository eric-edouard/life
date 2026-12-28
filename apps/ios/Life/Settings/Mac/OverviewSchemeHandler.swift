import Foundation
import LifeTransport
import WebKit

/// Custom `WKURLSchemeHandler` for the Mac Settings computer overview (`life-overview://app/...`).
/// Serves the original bundled overview HTML/JS/CSS/marks with its strict CSP, and proxies only an exact
/// allowlist of `(method, path)` requests through `LifeStore.overviewRequest`, which adds the bearer token
/// in Swift so the web page never holds it.
@MainActor
final class OverviewSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "life-overview"
    static let host = "app"
    static let readTimeoutSeconds: TimeInterval = 20
    static let writeTimeoutSeconds: TimeInterval = 65

    static let contentSecurityPolicy = [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self'",
        "font-src 'self'",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
        "require-trusted-types-for 'script'",
        "trusted-types 'none'",
    ].joined(separator: "; ")

    private static let allowedReads: Set<String> = [
        "/status/overview",
        "/status/overview/activity",
        "/status/overview/words",
        "/overview/screen",
    ]

    private static let allowedWrites: Set<String> = [
        "/overview/screen/forget",
        "/overview/satellite/collect",
        "/overview/satellite/disconnect",
        "/overview/press",
    ]

    typealias RequestSender =
        @MainActor @Sendable (
            _ method: String, _ path: String, _ query: [URLQueryItem], _ body: Data?, _ contentType: String?,
            _ timeout: TimeInterval
        ) async throws -> OverviewHTTPResponse

    private let send: RequestSender
    private var inFlight: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(send: @escaping RequestSender) {
        self.send = send
    }

    static func isAllowedAPI(method: String, path: String) -> Bool {
        switch method.uppercased() {
        case "GET": allowedReads.contains(path)
        case "POST": allowedWrites.contains(path)
        default: false
        }
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url,
            url.scheme == Self.scheme,
            url.host == Self.host
        else {
            urlSchemeTask.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let method = (urlSchemeTask.request.httpMethod ?? "GET").uppercased()
        let path = url.path

        if method == "GET", let asset = Self.bundledAsset(for: path) {
            respond(
                urlSchemeTask, url: url, statusCode: 200,
                headers: [
                    "Content-Security-Policy": Self.contentSecurityPolicy,
                    "Content-Type": asset.contentType,
                    "Referrer-Policy": "no-referrer",
                    "X-Content-Type-Options": "nosniff",
                ],
                data: asset.data)
            return
        }

        guard Self.isAllowedAPI(method: method, path: path) else {
            respond(
                urlSchemeTask, url: url, statusCode: 404,
                headers: [
                    "Cache-Control": "no-store",
                    "Content-Type": "text/plain; charset=utf-8",
                    "X-Content-Type-Options": "nosniff",
                ],
                data: Data("not found".utf8))
            return
        }

        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let body = urlSchemeTask.request.httpBody
        let contentType = urlSchemeTask.request.value(forHTTPHeaderField: "Content-Type")
        let timeout = method == "GET" ? Self.readTimeoutSeconds : Self.writeTimeoutSeconds
        let taskKey = ObjectIdentifier(urlSchemeTask)

        let task = Task { @MainActor [weak self] in
            defer { self?.inFlight.removeValue(forKey: taskKey) }
            guard let self else { return }
            do {
                let answer = try await self.send(method, path, query, body, contentType, timeout)
                guard !Task.isCancelled else { return }
                self.respond(
                    urlSchemeTask, url: url, statusCode: answer.statusCode,
                    headers: [
                        "Cache-Control": "no-store",
                        "Content-Type": answer.contentType,
                        "X-Content-Type-Options": "nosniff",
                    ],
                    data: answer.data)
            } catch {
                guard !Task.isCancelled else { return }
                self.respond(
                    urlSchemeTask, url: url, statusCode: 503,
                    headers: [
                        "Cache-Control": "no-store",
                        "Content-Type": "text/plain; charset=utf-8",
                        "X-Content-Type-Options": "nosniff",
                    ],
                    data: Data("Life isn't answering".utf8))
            }
        }
        inFlight[taskKey] = task
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        let taskKey = ObjectIdentifier(urlSchemeTask)
        inFlight.removeValue(forKey: taskKey)?.cancel()
    }

    func cancelAll() {
        for task in inFlight.values { task.cancel() }
        inFlight.removeAll()
    }

    private func respond(
        _ task: any WKURLSchemeTask, url: URL, statusCode: Int, headers: [String: String], data: Data
    ) {
        var allHeaders = headers
        allHeaders["Content-Length"] = String(data.count)
        guard
            let response = HTTPURLResponse(
                url: url, statusCode: statusCode, httpVersion: "HTTP/1.1", headerFields: allHeaders)
        else {
            task.didFailWithError(URLError(.cannotParseResponse))
            return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    private static func bundledAsset(for path: String) -> (data: Data, contentType: String)? {
        if path == "/DMSans.ttf", let fontURL = Bundle.main.url(forResource: "DMSans", withExtension: "ttf") {
            do {
                return (try Data(contentsOf: fontURL), "font/ttf")
            } catch {
                return nil
            }
        }
        let mapped = (path == "/" || path == "/overview") ? "/overview-page.html" : path
        let trimmed = mapped.hasPrefix("/") ? String(mapped.dropFirst()) : mapped
        let parts = trimmed.split(separator: "/").map(String.init)
        guard !parts.isEmpty, !parts.contains(".."),
            let base = Bundle.main.resourceURL?.appendingPathComponent("overview", isDirectory: true)
        else { return nil }
        let fileURL = parts.reduce(base) { $0.appendingPathComponent($1) }
        var data: Data
        do {
            data = try Data(contentsOf: fileURL)
        } catch {
            return nil
        }
        if mapped == "/tokens.css" {
            let css = String(decoding: data, as: UTF8.self).replacingOccurrences(
                of: #"@import\s+url\([^)]*\);\s*"#, with: "", options: .regularExpression)
            data = Data(css.utf8)
        } else if mapped == "/life-l.svg" {
            let svg = String(decoding: data, as: UTF8.self).replacingOccurrences(
                of: #"fill="[^"]*""#, with: #"fill="currentColor""#, options: .regularExpression)
            data = Data(svg.utf8)
        }
        return (data, mimeType(for: fileURL.pathExtension))
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html": "text/html; charset=utf-8"
        case "js": "text/javascript; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "svg": "image/svg+xml"
        case "png": "image/png"
        case "ttf": "font/ttf"
        default: "application/octet-stream"
        }
    }
}
