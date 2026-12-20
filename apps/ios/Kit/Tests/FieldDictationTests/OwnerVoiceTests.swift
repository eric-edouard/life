import Foundation
@testable import ServerAPI
import Testing

@Test func ownerVoiceUsesOnlyThePairedEndpointAndBoundsTheSample() throws {
    let client = ServerClient(server: { URL(string: "https://voice.test") }, token: { "test" })
    let read = try client.ownerVoiceRequest(sample: nil)
    let save = try client.ownerVoiceRequest(sample: Data(repeating: 1, count: 1_048_576))
    #expect(read.httpMethod == "GET")
    #expect(save.httpMethod == "POST")
    #expect(save.value(forHTTPHeaderField: "Content-Type") == "audio/ogg")
    for request in [read, save] {
        #expect(request.url?.absoluteString == "https://voice.test/owner-voice")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer test")
    }
    for sample in [Data(), Data(repeating: 1, count: 1_048_577)] {
        #expect(throws: URLError.self) { try client.ownerVoiceRequest(sample: sample) }
    }
    #expect(throws: ServerClient.ClientError.notPaired) { try ServerClient.unpaired.ownerVoiceRequest(sample: nil) }
}

@Test func ownerVoiceRefusesAnOldPairingAndCancelledSave() async throws {
    let fence = PairingFence()
    let server = try #require(URL(string: "https://voice.test"))
    let client = try #require(fence.client(.init(server: server, token: "test")))
    fence.advance()
    await #expect(throws: CancellationError.self) { try await client.saveOwnerVoice(Data([1])) }
    let cancelled = Task {
        withUnsafeCurrentTask { $0?.cancel() }
        return try await ServerClient.unpaired.saveOwnerVoice(Data([1]))
    }
    await #expect(throws: CancellationError.self) { try await cancelled.value }
}

@Test func ownerVoiceRequiresAnExplicitReadyReply() throws {
    for state in OwnerVoiceState.allCases {
        let data = Data(#"{"state":"\#(state.rawValue)"}"#.utf8)
        #expect(try JSONDecoder().decode(ServerClient.OwnerVoiceReply.self, from: data).state == state)
    }
    let future = Data(#"{"state":"pending"}"#.utf8)
    #expect(try JSONDecoder().decode(ServerClient.OwnerVoiceReply.self, from: future).state == .unknown)
    #expect(throws: DecodingError.self) {
        try JSONDecoder().decode(ServerClient.OwnerVoiceReply.self, from: Data("{}".utf8))
    }
}
