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

@Test func wakeSeedRequiresASeparateBoundedSaveOnThePairedComputer() throws {
    let client = ServerClient(server: { URL(string: "https://voice.test") }, token: { "test" })
    let clip = Data(repeating: 1, count: 1_048_576)
    let consent = "X-Wake-Seed-Consent"
    let read = try client.wakeSeedsRequest(sample: nil)
    #expect(read.httpMethod == "GET")
    #expect(read.value(forHTTPHeaderField: consent) == nil)
    #expect(try client.ownerVoiceRequest(sample: clip).value(forHTTPHeaderField: consent) == nil)
    let save = try client.wakeSeedsRequest(sample: clip)
    #expect(save.httpMethod == "POST")
    #expect(save.value(forHTTPHeaderField: consent) == "local-retain")
    #expect(save.value(forHTTPHeaderField: "Content-Type") == "audio/ogg")
    #expect(save.value(forHTTPHeaderField: "Authorization") == "Bearer test")
    #expect(save.url?.absoluteString == "https://voice.test/owner-voice/wake-seeds")
    for sample in [Data(), Data(repeating: 1, count: 1_048_577)] {
        #expect(throws: URLError.self) { try client.wakeSeedsRequest(sample: sample) }
    }
}

@Test func ownerVoiceDistinguishesARefusedRouteFromAConnectionProblem() throws {
    let url = try #require(URL(string: "https://voice.test/owner-voice"))
    for status in [401, 403, 404, 429, 502] {
        let reply = try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
        do {
            _ = try ServerClient.check(Data(), reply)
            Issue.record("A refused voice request must stay refused")
        } catch let error as ServerClient.ClientError {
            #expect(error.refusesVoiceSetup == (status == 403 || status == 404))
        }
    }
    #expect(!ServerClient.ClientError.notPaired.refusesVoiceSetup)
}

@Test func voiceInvitationRechecksAfterInstallationAndReturningFromSetup() {
    typealias Invitation = OwnerVoiceState.Invitation
    let reads: [OwnerVoiceState?] = [nil, .unavailable, .busy, .retry, .needed, .needed, .ready]
    #expect(
        reads.map { Invitation($0, skipped: false) } == [
            .waiting, .waiting, .waiting, .waiting, .offer, .offer, .hidden,
        ])
    #expect(reads.allSatisfy { Invitation($0, skipped: true) == .hidden })
    #expect(Invitation(.unknown, skipped: false) == .hidden)
}

@MainActor @Test func onlyAnAcceptedWakeSampleEnablesDetectionAndAnEnableFailureIsSeparate() async {
    var writes = 0
    for state: WakeSeedState in [.needed, .retry, .unavailable, .unknown, .ready] {
        let saved = WakeSeedStatus(state: state, count: 0, target: 1)
        let enabled = await saved.enableAfterSave {
            writes += 1; return true
        }
        #expect(enabled == (state == .ready))
    }
    #expect(writes == 1)
    let accepted = WakeSeedStatus(state: .ready, count: 1, target: 1)
    let failed = await accepted.enableAfterSave { false }
    #expect(!failed)
    #expect(accepted.state == .ready)
}
