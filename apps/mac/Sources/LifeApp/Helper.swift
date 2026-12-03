import Foundation
import os

/// Life's helper: the compiled binary in the bundle (`Contents/Helpers/life`), run with its files (`LIFE_CODE_DIR`), the
/// owner's data and Life's state under Application Support (Life keeps its secrets there, `SECRETS`), and any secret an
/// older Life left in the Keychain. The app never reads Life's files itself: it asks the helper (`app`, `computer`,
/// `settings`, `init`, `engine`, `backup`, `pair`, `sign-in`, `voice`, `connect-google`), so their shape lives in one place.
enum Helper {
  static let support = FileManager.default.homeDirectoryForCurrentUser
    .appending(path: "Library/Application Support/Life")
  static let data = support.appending(path: "data")
  static let state = support.appending(path: "state")
  static let binary = Bundle.main.bundleURL.appending(path: "Contents/Helpers/life")
  static let resources = Bundle.main.bundleURL.appending(path: "Contents/Resources/life")

  /// A GUI app's PATH is bare, so the usual tool folders are added (claude, codex), after the bundled tools (git, gog,
  /// and uv in `Helpers`, which the homeserver setup runs), which come first.
  static var path: String {
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let helpers = Bundle.main.bundleURL.appending(path: "Contents/Helpers")
    let extra = [
      helpers.appending(path: "tools/bin").path, helpers.path, "\(home)/.local/bin", "\(home)/.bun/bin",
      "/opt/homebrew/bin", "/usr/local/bin",
    ]
    return (extra + [ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin"]).joined(separator: ":")
  }

  /// The helper's environment: `path`, Life's folders, and the secrets an older Life left in the Keychain (Life writes
  /// its own as files now, `SECRETS` in `core/secret.ts`).
  static var environment: [String: String] {
    var env = ProcessInfo.processInfo.environment
    // Guard against inherited ephemeral TMPDIRs (e.g. launcher shells whose temp folder is later deleted):
    // compiled Bun helpers extract native addons (.node) into TMPDIR at runtime.
    let currentTmp = env["TMPDIR"] ?? ""
    var isDir: ObjCBool = false
    if currentTmp.isEmpty
      || !FileManager.default.fileExists(atPath: currentTmp, isDirectory: &isDir)
      || !isDir.boolValue
    {
      env["TMPDIR"] = FileManager.default.temporaryDirectory.path
    }
    env["PATH"] = path
    env["LIFE_CODE_DIR"] = resources.path
    env["LIFE_OWNER_DATA_DIR"] = data.path
    env["LIFE_STATE_DIR"] = state.path
    env["LIFE_EVENTKIT"] = Bundle.main.bundleURL.appending(path: "Contents/Helpers/life-eventkit").path
    env["GIT_TEMPLATE_DIR"] = ""  // the bundled git carries no templates (a signed app holds only code)
    env["LIFE_BRIDGES_DIR"] = Bundle.main.bundleURL.appending(path: "Contents/Helpers/bridges").path
    env["LIFE_LLAMA_SERVER"] = Bundle.main.bundleURL.appending(path: "Contents/Helpers/llama/llama-server").path
    env.merge(Keychain.all()) { _, kept in kept }
    return env
  }

  /// The environment a tool on this Mac runs in (`claude`, its installer): the usual folders on `PATH`, so it finds what
  /// the helper finds, and none of Life's secrets.
  static var toolEnvironment: [String: String] {
    ProcessInfo.processInfo.environment.merging(["PATH": path]) { _, p in p }
  }

  static func process(_ args: [String]) -> Process {
    let p = Process()
    p.executableURL = binary
    p.arguments = args
    p.environment = environment
    p.currentDirectoryURL = support
    return p
  }

  /// One command to its end: its exit code, what it printed (JSON for the app's reads) and its errors apart. `input` goes
  /// to its stdin (a key, never an argument other processes could list). A command the app reads line by line as it runs
  /// is `stream`'s; the rest go through here.
  static func run(
    executable: URL, _ args: [String], environment: [String: String], input: String? = nil
  ) async -> (code: Int32, out: String, err: String) {
    // Life's folder is the working directory, and a tool the setup runs needs it to exist.
    try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
    let p = Process()
    p.executableURL = executable
    p.arguments = args
    p.environment = environment
    p.currentDirectoryURL = support
    let out = Pipe()
    let err = Pipe()
    p.standardOutput = out
    p.standardError = err
    let stdin = Pipe()
    if input != nil { p.standardInput = stdin }
    do { try p.run() } catch { return (-1, "", error.localizedDescription) }
    if let input {
      stdin.fileHandleForWriting.write(Data(input.utf8))
      try? stdin.fileHandleForWriting.close()
    }
    async let o = Task.detached { out.fileHandleForReading.readDataToEndOfFile() }.value
    async let e = Task.detached { err.fileHandleForReading.readDataToEndOfFile() }.value
    let (od, ed) = await (o, e)
    p.waitUntilExit()
    return (p.terminationStatus, String(decoding: od, as: UTF8.self), String(decoding: ed, as: UTF8.self))
  }

  /// One helper command, with the helper's own binary, environment and stdin.
  static func run(_ args: [String], input: String? = nil) async -> (code: Int32, out: String, err: String) {
    await run(executable: binary, args, environment: environment, input: input)
  }

  /// One helper command, its stdout lines passed to `line` as it prints, to its exit code. A cancelled task ends the
  /// process: a sign-in he leaves leaves no work behind.
  static func stream(
    _ args: [String], _ line: @escaping @MainActor (String) -> Void
  ) async -> Int32 {
    let p = process(args)
    let out = Pipe()
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    return await withTaskCancellationHandler {
      do { try p.run() } catch { return -1 }
      // A task already cancelled when it starts: the handler ran before the process did.
      if Task.isCancelled { p.terminate() }
      do {
        for try await text in out.fileHandleForReading.bytes.lines {
          await line(text)
        }
      } catch {}
      p.waitUntilExit()
      return p.terminationStatus
    } onCancel: {
      if p.isRunning { p.terminate() }
    }
  }

  /// What the app shows (`life app`): nil while the helper can't answer.
  static func info() async -> Info? {
    try? JSONDecoder().decode(Info.self, from: Data(await run(["app"]).out.utf8))
  }

  /// What this computer is (`life computer`): nil while the helper can't answer.
  static func computer() async -> Computer? {
    try? JSONDecoder().decode(Computer.self, from: Data(await run(["computer"]).out.utf8))
  }
}

/// The helper's `app` answer: what the app knows about this Mac without reading Life's files.
struct Info: Decodable {
  struct Owner: Decodable {
    let name: String
    let email: String?
    let phone: String?
  }

  let started: Bool
  /// The owner's persisted name, email and phone from truth/people.yaml once started.
  let owner: Owner?
  /// No phone paired means setup never finished: the app opens its window.
  let phonePaired: Bool
  /// How often the nightly's due work runs, and how long a stopped helper command waits before it starts again.
  let nightlyEveryMinutes: Int
  let restartAfterSeconds: Int
  /// The helper commands the host keeps running, each as its arguments (`supervisedOf`, host/supervised.ts).
  let supervised: [[String]]
  let status: Status
}

/// What this computer is (`life computer`): its line for setup's first step, whether it can hear his voice itself, and which languages local speech handles.
struct Computer: Decodable {
  let line: String
  let capable: Bool
  let localLanguages: [String]?
}

/// The gateway's status reads on this Mac (`apps/server/src/host/http/status-reads.ts`, the local port) and the key
/// that opens them.
struct Status: Decodable {
  let url: String
  let key: String

  /// One read, decoded: nil while the gateway doesn't answer.
  func read<T: Decodable>(_ path: String) async -> T? {
    guard let url = URL(string: url + path) else { return nil }
    var req = URLRequest(url: url)
    req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
    guard let (data, res) = try? await URLSession.shared.data(for: req),
      (res as? HTTPURLResponse)?.statusCode == 200
    else { return nil }
    do {
      return try JSONDecoder.life().decode(T.self, from: data)
    } catch {
      // The gateway answered in a shape the app doesn't know: an update of one without the other.
      Logger(subsystem: "app.life.mac", category: "status").error("\(path): \(error)")
      return nil
    }
  }

  /// Every integration, in the order a user meets them: what the setup window and the menu show.
  func integrations() async -> [Integration]? { await read("status/integrations") }

  /// One local messaging sign-in step (`POST /network/sign-in` on `LOCAL_PORT`, never `/mcp`).
  /// Uses a 900 s timeout so first-time Synapse setup (`uv venv` + `uv pip install`) and held waits never time out early.
  func signInToNetwork(_ request: SignInRequest) async throws -> SignInReply {
    guard let endpoint = URL(string: url + "network/sign-in") else {
      throw NetworkSignInError.unreachable
    }
    var req = URLRequest(url: endpoint)
    req.httpMethod = "POST"
    req.timeoutInterval = 900
    req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try JSONEncoder().encode(request)
    let data: Data
    let res: URLResponse
    do {
      (data, res) = try await URLSession.shared.data(for: req)
    } catch {
      throw NetworkSignInError.unreachable
    }
    let status = (res as? HTTPURLResponse)?.statusCode ?? 0
    if status == 200 {
      return try SignInReply.parsed(data)
    }
    struct ErrorBody: Decodable { let error: String? }
    if let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error, !message.isEmpty {
      throw NetworkSignInError.refused(message)
    }
    throw NetworkSignInError.unreachable
  }
}

/// The app's few secrets, as generic passwords under `service`.
enum Keychain {
  /// "Life" only for a build signed by a team (a release): an ad-hoc or unsigned dev build gets its own service, so
  /// running one never reads the owner's items (macOS would ask him once per item, per build).
  static let service = isTeamSigned() ? "Life" : "Life (development build)"

  static func isTeamSigned() -> Bool {
    var code: SecCode?
    var staticCode: SecStaticCode?
    var info: CFDictionary?
    guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
      SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
      SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess
    else { return false }
    return (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] is String
  }

  static func read(_ name: String) -> String? {
    let q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: name, kSecReturnData as String: true,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let d = item as? Data else { return nil }
    return String(decoding: d, as: UTF8.self)
  }

  /// Every secret kept for Life, by name: the helper takes what it reads from its environment.
  static func all() -> [String: String] {
    let q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecMatchLimit as String: kSecMatchLimitAll, kSecReturnAttributes as String: true,
    ]
    var items: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &items) == errSecSuccess,
      let list = items as? [[String: Any]]
    else { return [:] }
    var out: [String: String] = [:]
    for name in list.compactMap({ $0[kSecAttrAccount as String] as? String }) {
      out[name] = read(name)
    }
    return out
  }

}

extension JSONDecoder {
  /// Life's instants: ISO 8601, with milliseconds or without.
  static func life() -> JSONDecoder {
    let d = JSONDecoder()
    d.dateDecodingStrategy = .custom { decoder in
      let s = try decoder.singleValueContainer().decode(String.self)
      if let at = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s) { return at }
      return try Date.ISO8601FormatStyle().parse(s)
    }
    return d
  }
}
