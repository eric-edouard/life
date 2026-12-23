import Foundation
import Synchronization
import Testing

@testable import ServerAPI

/// The paired computer as the phone meets it: it says what it holds, forgets when told to, or (an older one) says
/// nothing of it.
private final class ComputerStub: URLProtocol {
    struct Request: Equatable {
        var recording: String?
        var kept: Int?
        var body: Data
    }
    static let requests = Mutex<[Request]>([])
    static let forgets = Mutex(false)
    static let saysNothingOfWhatItHolds = Mutex(false)

    override class func canInit(with _: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {
        // Nothing in flight.
    }

    override func startLoading() {
        var body = Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var chunk = [UInt8](repeating: 0, count: 4096)
            while case let count = stream.read(&chunk, maxLength: chunk.count), count > 0 {
                body.append(chunk, count: count)
            }
            stream.close()
        }
        let sent = Request(
            recording: request.value(forHTTPHeaderField: "X-Recording"),
            kept: request.value(forHTTPHeaderField: "X-Kept").flatMap { Int($0) }, body: body)
        Self.requests.withLock { $0.append(sent) }
        let forgot = (sent.kept ?? 0) > 0 && Self.forgets.withLock { $0 }
        var answer = #"{"text":"words"}"#
        if forgot {
            answer = #"{"error":"send_whole","message":"send it all"}"#
        } else if let kept = sent.kept, request.value(forHTTPHeaderField: "X-Preview") != nil,
            !Self.saysNothingOfWhatItHolds.withLock({ $0 })
        {
            answer = #"{"text":"words","held":\#(kept + body.count)}"#
        }
        let response = HTTPURLResponse(
            url: request.url ?? URL(fileURLWithPath: "/"), statusCode: forgot ? 409 : 200, httpVersion: nil,
            headerFields: ["Content-Type": "application/json"])
        if let response { client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed) }
        client?.urlProtocol(self, didLoad: Data(answer.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    static func upload() -> ComposerUpload {
        requests.withLock { $0 = [] }
        forgets.withLock { $0 = false }
        saysNothingOfWhatItHolds.withLock { $0 = false }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ComputerStub.self]
        return ComposerUpload(
            client: ServerClient(
                server: { URL(string: "https://voice.test") }, session: URLSession(configuration: configuration),
                token: { "t" }))
    }
}

@Suite(.serialized) struct ComposerUploadTests {
    private let early = Data(repeating: 1, count: 3_000)
    private var later: Data { early + Data(repeating: 2, count: 3_000) }

    @Test func eachRequestCarriesWhatIsNewAndTryAgainCarriesAll() async throws {
        let upload = ComputerStub.upload()
        await upload.begin()
        _ = try await upload.words(early, isPreview: true)
        _ = try await upload.words(later, isPreview: false)
        _ = try await upload.words(later, isPreview: false)
        let sent = ComputerStub.requests.withLock { $0 }
        #expect(sent.map(\.kept) == [0, 3_000, nil])
        #expect(sent.map(\.body.count) == [3_000, 3_000, 6_000])
        #expect(sent[0].recording != nil && sent[0].recording == sent[1].recording && sent[2].recording == nil)
    }

    @Test func aComputerThatForgotGetsAllOfItAtOnce() async throws {
        let upload = ComputerStub.upload()
        await upload.begin()
        _ = try await upload.words(early, isPreview: true)
        ComputerStub.forgets.withLock { $0 = true }
        #expect(try await upload.words(later, isPreview: false) == .init(text: "words"))
        let sent = ComputerStub.requests.withLock { $0 }
        #expect(sent.map(\.kept) == [0, 3_000, 0])
        #expect(sent.last?.body == later)
    }

    @Test func aComputerUnsureOfItsWordsSaysSo() throws {
        let answer = try JSONDecoder().decode(
            ServerClient.ComposerAnswer.self, from: Data(#"{"text":"sawadee","unsure":true}"#.utf8))
        #expect(answer.words == .init(text: "sawadee", isUnsure: true))
    }

    @Test func onlyWhatTheComputerSaysItHoldsIsLeftOut() async throws {
        let upload = ComputerStub.upload()
        ComputerStub.saysNothingOfWhatItHolds.withLock { $0 = true }
        await upload.begin()
        _ = try await upload.words(early, isPreview: true)
        _ = try await upload.words(later, isPreview: false)
        #expect(ComputerStub.requests.withLock { $0 }.last?.body == later)
    }
}
