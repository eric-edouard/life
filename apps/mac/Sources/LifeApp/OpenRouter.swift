import CryptoKit
import Foundation

/// OpenRouter's sign-in, inside Life's window: his own code (PKCE, so only this Mac can exchange it), returned to a loopback
/// address nothing listens on, then the key its exchange mints.
enum OpenRouter {
  /// The key its sign-in mints: `nil` when he closed the page before allowing Life, or the exchange failed.
  @MainActor
  static func key(in sheet: WebSheet) async -> String? {
    // PKCE: only this Mac knows the verifier the challenge was made from, and the state proves the answer is ours.
    let verifier = random(32)
    let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
    let state = random(16)
    guard var url = URLComponents(string: "https://openrouter.ai/auth") else { return nil }
    url.queryItems = [
      URLQueryItem(name: "callback_url", value: "\(callback)?state=\(state)"),
      URLQueryItem(name: "code_challenge", value: challenge),
      URLQueryItem(name: "code_challenge_method", value: "S256"),
      URLQueryItem(name: "limit", value: "20"),
      URLQueryItem(name: "key_label", value: "Life"),
    ]
    guard let page = url.url,
      case .caught(let back) = await sheet.open(page, until: isCallback),
      let items = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems,
      items.first(where: { $0.name == "state" })?.value == state,
      let code = items.first(where: { $0.name == "code" })?.value
    else { return nil }
    return await exchange(code, verifier)
  }

  /// The loopback address the sign-in returns its code to: a page inside Life's window, so no server listens on the port.
  private static let callback = "http://localhost:3000/life"

  /// Whether a page is on that address: the one the sign-in returns to.
  private static func isCallback(_ url: URL) -> Bool {
    url.host() == "localhost" && url.port == 3000 && url.path() == "/life"
  }

  /// The key the code mints, from OpenRouter's own exchange.
  private static func exchange(_ code: String, _ verifier: String) async -> String? {
    guard let endpoint = URL(string: "https://openrouter.ai/api/v1/auth/keys") else { return nil }
    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONSerialization.data(
      withJSONObject: ["code": code, "code_verifier": verifier, "code_challenge_method": "S256"])
    guard let (data, _) = try? await URLSession.shared.data(for: request),
      let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let key = answer["key"] as? String
    else { return nil }
    return key
  }

  /// Random bytes as OAuth exchanges them: base64url, no padding.
  private static func random(_ count: Int) -> String {
    Data((0..<count).map { _ in UInt8.random(in: .min ... .max) }).base64URL
  }
}
