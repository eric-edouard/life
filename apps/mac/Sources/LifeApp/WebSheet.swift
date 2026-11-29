import AppKit
import Observation
import SwiftUI
import WebKit

/// A page opened inside Life's window (the design's `.sheet`): a sign-in or a payment, so he never hunts for a browser tab.
/// It reports how it ended — he closed it, or it reached the one address it was opened for.
@MainActor @Observable
final class WebSheet {
  /// How an opened page ended: closed by him, or at the address the flow waits for.
  enum End {
    case closed
    case caught(URL)
  }

  private(set) var page: URL?
  /// What the bar shows: the page's host and its path, as a browser would.
  private(set) var address = ""
  var isLoading = true
  var isOpen: Bool { page != nil }
  /// The addresses this opening waits for, and the flow's own end once they arrive.
  private var catches: ((URL) -> Bool)?
  private var ending: ((End) -> Void)?

  /// Opens `page` and waits for the web view to reach one of `until`'s addresses, or for him to close it.
  func open(_ page: URL, until catches: @escaping (URL) -> Bool) async -> End {
    if isOpen { close() }
    self.page = page
    address = Self.address(page)
    isLoading = true
    self.catches = catches
    return await withCheckedContinuation { continuation in
      ending = { continuation.resume(returning: $0) }
    }
  }

  /// Opens `page` and waits only for him to close it: a page he reads, or signs in on, with nothing to catch.
  @discardableResult
  func open(_ page: URL) async -> End {
    await open(page) { _ in false }
  }

  /// Closes it: his Cancel, or the flow taking the address it caught.
  func close() { finish(.closed) }

  /// The web view is about to load a page: the one address this opening waits for is taken here, and never loaded.
  func willLoad(_ url: URL) -> Bool {
    guard let catches, catches(url) else { return false }
    finish(.caught(url))
    return true
  }

  /// The bar follows the page: what it loads, and what it shows once it is there.
  func loaded(_ url: URL?, loading: Bool) {
    isLoading = loading
    if let url { address = Self.address(url) }
  }

  private func finish(_ end: End) {
    page = nil
    catches = nil
    let ending = ending
    self.ending = nil
    ending?(end)
  }

  /// A page's host and path, the query left out: "openrouter.ai/auth".
  private static func address(_ url: URL) -> String {
    (url.host() ?? "") + url.path()
  }
}

/// The sheet over the page: the dim layer, the bar, the page itself, and Life's own line about Google's refusals under it.
struct WebSheetView: View {
  let sheet: WebSheet

  var body: some View {
    ZStack {
      Color.black.opacity(0.6)
      VStack(spacing: 12) {
        VStack(spacing: 0) {
          bar
          if let page = sheet.page {
            WebView(sheet: sheet, page: page).id(page)
          }
        }
        .frame(width: 640, height: 520)
        .background(Brand.Light.bg)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .shadow(color: .black.opacity(0.5), radius: 30, y: 20)
        Text(
          "Inside Life’s window. Signing in with Google? Use your email here: Google refuses sign-ins inside apps."
        )
        .font(Brand.sans(12.5))
        .foregroundStyle(Brand.muted)
        .multilineTextAlignment(.center)
        .frame(maxWidth: 560)
      }
      .padding(24)
    }
    .ignoresSafeArea()
  }

  /// The bar: the spinner while it loads, the address, and Cancel at the right.
  private var bar: some View {
    HStack(spacing: 8) {
      if sheet.isLoading {
        Spinner().foregroundStyle(Brand.Light.muted)
      }
      Text(sheet.address).font(Brand.sans(12.5)).foregroundStyle(Brand.Light.muted)
      Spacer(minLength: 8)
      Button("Cancel") { sheet.close() }
        .buttonStyle(.plain)
        .font(Brand.sans(12.5, 600))
        .foregroundStyle(Brand.Light.muted)
    }
    .padding(.horizontal, 14)
    .frame(height: 38)
    .background(Brand.Light.line)
  }
}

/// The page itself, in a web view whose loads are offered to the sheet first, so the address it waits for is never loaded.
struct WebView: NSViewRepresentable {
  let sheet: WebSheet
  let page: URL

  func makeNSView(context: Context) -> WKWebView {
    let view = WKWebView()
    view.navigationDelegate = context.coordinator
    view.load(URLRequest(url: page))
    return view
  }

  func updateNSView(_ view: WKWebView, context: Context) {}

  func makeCoordinator() -> Coordinator { Coordinator(sheet: sheet) }

  @MainActor
  final class Coordinator: NSObject, WKNavigationDelegate {
    let sheet: WebSheet

    init(sheet: WebSheet) { self.sheet = sheet }

    func webView(_ view: WKWebView, didStartProvisionalNavigation: WKNavigation?) {
      sheet.loaded(view.url, loading: true)
    }

    func webView(_ view: WKWebView, didFinish: WKNavigation?) {
      sheet.loaded(view.url, loading: false)
    }

    func webView(_ view: WKWebView, didFail: WKNavigation?, withError error: Error) {
      sheet.loaded(view.url, loading: false)
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
      guard let url = action.request.url else { return .allow }
      return sheet.willLoad(url) ? .cancel : .allow
    }
  }
}
