import Foundation
import Library
import Testing

@testable import Upload
import ServerAPI
import Timeline
import Wire

/// The client against the server's own spec (`apps/voice-server/openapi.json`, kept fresh by the gate): every enum the client
/// mirrors has the spec's values, and every path it calls exists.
private let apps = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

private func spec() throws -> [String: Any] {
    let data = try Data(contentsOf: apps.appending(path: "voice-server/openapi.json"))
    return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
}

/// The enum values of a schema, or of a property inside it (an array's items crossed on the way). A nullable enum's
/// `null` is left out.
private func values(_ spec: [String: Any], _ schema: String, _ properties: [String]) throws -> Set<String> {
    let components = try #require(spec["components"] as? [String: Any])
    var node = try #require((components["schemas"] as? [String: Any])?[schema] as? [String: Any])
    for property in properties {
        node = node["items"] as? [String: Any] ?? node
        node = try #require((node["properties"] as? [String: Any])?[property] as? [String: Any])
    }
    return Set(try #require(node["enum"] as? [Any]).compactMap { $0 as? String })
}

@Test func mirroredEnumsMatchTheSpec() throws {
    let spec = try spec()
    /// The Swift cases are the spec's, without the `unknown` fallback unless the server sends it too.
    func mirrors<T: UnknownTolerant>(_: T.Type, _ schema: String, _ properties: String...) throws {
        let server = try values(spec, schema, properties)
        let client = Set(T.allCases.map(\.rawValue))
        #expect((server.contains("unknown") ? client : client.subtracting(["unknown"])) == server, "\(T.self)")
    }
    try mirrors(AppleHealthMeasurement.Stage.self, "SleepStage")
    let components = try #require(spec["components"] as? [String: Any])
    let schemas = try #require(components["schemas"] as? [String: [String: Any]])
    let union = try #require(schemas["Measurement"]?["oneOf"] as? [[String: String]])
    let kinds = try union.flatMap { ref in
        let name = try #require(ref["$ref"]?.split(separator: "/").last.map(String.init))
        return try values(spec, name, ["kind"])
    }
    #expect(Set(kinds) == Set(AppleHealthMeasurement.Kind.allCases.map(\.rawValue)).subtracting(["unknown"]))
    try mirrors(ServerClient.Switches.Engine.self, "Switches", "engine")
    try mirrors(ServerClient.MacLLM.Reason.self, "MacLlm", "reason")
    try mirrors(WaitingReason.self, "FeedConversation", "waiting", "reason")
    try mirrors(LatestTurns.Listening.self, "LatestTurns", "passages", "voices")
    try mirrors(LatestTurns.VoiceState.self, "LatestTurns", "passages", "turns", "speaker", "state")
    try mirrors(LatestTurns.Wordless.Blocker.self, "LatestTurns", "wordless", "blockedBy")
}

/// Paths are read from the sources: each literal the client passes to `request(`, `send(` or `path =`, or sends on its
/// own line with a method, and each one the health outbox is given. Interpolations become `{}`, as the spec's
/// parameters do.
@Test func everyPathTheClientCallsExists() throws {
    let paths = try #require(try spec()["paths"] as? [String: Any]).keys.map {
        String($0.dropFirst()).replacing(/\{[A-Za-z]+\}/, with: "{}")
    }
    let read = { (file: String) in try String(contentsOf: apps.appending(path: "ios/\(file)"), encoding: .utf8) }
    let folder = apps.appending(path: "ios/Kit/Sources/ServerAPI")
    let client = try FileManager.default.subpathsOfDirectory(atPath: folder.path())
        .filter { $0.hasSuffix(".swift") }.sorted()
        .map { try read("Kit/Sources/ServerAPI/\($0)") }.joined()
    let outbox = try [
        "Kit/Sources/Health/ErrorReporter.swift", "Kit/Sources/Health/EventReporter.swift",
        "Life/Health/HealthReporter.swift",
    ].map(read).joined()
    let call =
        /(?:request\(|send\(|path = |= \("(?:GET|POST|PUT|PATCH|DELETE)", |\n\s+)"([a-z][A-Za-z\/\\()-]*)"(?=\)|, method:|,|\n)/
    let queued = /path: "([a-z][a-z\/-]*)", urgent/
    let literals = client.matches(of: call).map(\.output.1) + outbox.matches(of: queued).map(\.output.1)
    let called = Set(literals.map { String($0).replacing(/\\\([a-z][A-Za-z]*(?:\([a-z]+\))?\)/, with: "{}") })
    #expect(called.contains("dictation/press"))
    #expect(called.count > 12, "the parser still finds the client's calls")
    #expect(called.subtracting(paths).isEmpty, "\(called.subtracting(paths).sorted())")
}

@Test func unknownServerValuesNeverFailTheFeedsState() throws {
    let state = Data(
        #"""
        {"mac":{"llm":{"able":false,"reason":"vacation"}},
         "switches":{"transcription":true,"ai":true,"engine":"future","openAppAfterMinutes":15}}
        """#.utf8)
    let decoded = try JSONDecoder.wire.decode(ServerClient.FeedState.self, from: state)
    #expect(decoded.mac?.llm?.reason == .unknown)
    #expect(decoded.switches?.engine == .unknown)
}

@Test func processingEngineIsBackwardAndForwardCompatible() throws {
    let decoder = JSONDecoder()
    let old = try decoder.decode(
        ServerClient.Switches.self, from: Data(#"{"transcription":true,"ai":false,"openAppAfterMinutes":15}"#.utf8))
    #expect(old.engine == .claude)
    let newer = try decoder.decode(
        ServerClient.Switches.self,
        from: Data(#"{"transcription":true,"ai":true,"engine":"future","openAppAfterMinutes":15}"#.utf8))
    #expect(newer.engine == .unknown)
}

@Test func heyLifeThresholdDecodesSetResetAndOmitted() throws {
    let decoder = JSONDecoder()
    let omitted = try decoder.decode(
        ServerClient.Switches.self,
        from: Data(#"{"transcription":true,"ai":false,"openAppAfterMinutes":15,"heyLife":true}"#.utf8))
    #expect(omitted.heyLife == true)
    #expect(omitted.heyLifeThreshold == nil)

    let custom = try decoder.decode(
        ServerClient.Switches.self,
        from: Data(
            #"{"transcription":true,"ai":false,"openAppAfterMinutes":15,"heyLife":true,"heyLifeThreshold":0.96,"heyLifeModelSha":"abc123"}"#
                .utf8
        ))
    #expect(custom.heyLifeThreshold == 0.96)
    #expect(custom.heyLifeModelSha == "abc123")

    let reset = try decoder.decode(
        ServerClient.Switches.self,
        from: Data(
            #"{"transcription":true,"ai":false,"openAppAfterMinutes":15,"heyLife":true,"heyLifeThreshold":0.94,"heyLifeModelSha":null}"#
                .utf8
        ))
    #expect(reset.heyLifeThreshold == 0.94)
    #expect(reset.heyLifeModelSha == nil)
}
