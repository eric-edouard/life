import AppKit
import CryptoKit
import Foundation
import Network

/// OpenRouter's sign-in, in his own browser (where his passwords are): his own code (PKCE, so only this Mac can exchange
/// it), returned to a loopback port Life listens on for that one answer, then the key its exchange mints.
enum OpenRouter {
  /// The key its sign-in mints, its page given to `open`: `nil` when he didn't allow Life within ten minutes, or the
  /// exchange failed.
  @MainActor
  static func key(open: (URL) -> Void) async -> String? {
    // PKCE: only this Mac knows the verifier the challenge was made from, and the state proves the answer is ours.
    let verifier = random(32)
    let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
    let state = random(16)
    // OpenRouter takes a localhost callback on any port: the one the system gives the listener.
    guard let listener = try? NWListener(using: loopback) else { return nil }
    defer { listener.cancel() }
    // The listener fails to start without its connection handler: the answers' stream sets it first.
    let answers = callbacks(to: listener)
    guard let port = await ready(listener),
      var url = URLComponents(string: "https://openrouter.ai/auth")
    else { return nil }
    url.queryItems = [
      URLQueryItem(name: "callback_url", value: "http://localhost:\(port)/life?state=\(state)"),
      URLQueryItem(name: "code_challenge", value: challenge),
      URLQueryItem(name: "code_challenge_method", value: "S256"),
      URLQueryItem(name: "limit", value: "20"),
      URLQueryItem(name: "key_label", value: "Life"),
    ]
    guard let page = url.url else { return nil }
    open(page)
    var next = answers.makeAsyncIterator()
    guard let back = await next.next(),
      let items = URLComponents(string: back)?.queryItems,
      items.first(where: { $0.name == "state" })?.value == state,
      let code = items.first(where: { $0.name == "code" })?.value
    else { return nil }
    NSApp.activate()
    return await exchange(code, verifier)
  }

  /// Loopback only: nothing off this Mac can reach the port.
  private static var loopback: NWParameters {
    let parameters = NWParameters.tcp
    parameters.requiredInterfaceType = .loopback
    return parameters
  }

  /// The port the listener got, once it listens.
  private static func ready(_ listener: NWListener) async -> UInt16? {
    let ports = AsyncStream<UInt16?> { continuation in
      listener.stateUpdateHandler = { state in
        switch state {
        case .ready: continuation.yield(listener.port?.rawValue); continuation.finish()
        case .failed, .cancelled: continuation.finish()
        default: break
        }
      }
      listener.start(queue: .main)
    }
    for await port in ports { return port }
    return nil
  }

  /// The first request's path and query, answered with a page that sends him back to Life; nothing after ten minutes.
  private static func callbacks(to listener: NWListener) -> AsyncStream<String> {
    AsyncStream<String> { continuation in
      DispatchQueue.main.asyncAfter(deadline: .now() + 600) { continuation.finish() }
      listener.newConnectionHandler = { connection in
        connection.start(queue: .main)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { data, _, _, _ in
          // "GET /life?state=…&code=… HTTP/1.1": the target is the request line's second word.
          let line = data.flatMap { String(data: $0, encoding: .utf8) }?.prefix { $0 != "\r" && $0 != "\n" }
          let target = line?.split(separator: " ").dropFirst().first.map(String.init)
          connection.send(content: Data(page.utf8), completion: .contentProcessed { _ in connection.cancel() })
          if let target, target.hasPrefix("/life") {
            continuation.yield(target)
            continuation.finish()
          }
        }
      }
    }
  }

  /// What his browser shows once OpenRouter sent him back.
  private static let page = """
    HTTP/1.1 200 OK\r
    Content-Type: text/html; charset=utf-8\r
    Connection: close\r
    \r
    <!doctype html><meta charset="utf-8"><title>Life</title>\
    <body style="font:16px -apple-system;margin:4em;text-align:center">Back to Life: you can close this tab.</body>
    """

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
