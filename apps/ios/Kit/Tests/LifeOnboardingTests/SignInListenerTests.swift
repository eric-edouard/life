import Foundation
import LifeOnboarding
import Testing

/// A made-up sign-in page coming back to this device, and the listener's refusals.
@Suite(.serialized) struct SignInListenerTests {
    private static func page(port: UInt16, host: String = "127.0.0.1", state: String = "made-up") -> String {
        "https://auth.example.test/authorize?redirect_uri=http%3A%2F%2F\(host)%3A\(port)%2Fcallback&state=\(state)"
    }

    private static func status(_ port: UInt16, _ target: String) async throws -> Int {
        let url = try #require(URL(string: "http://127.0.0.1:\(port)\(target)"))
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let (_, response) = try await session.data(from: url)
        return (response as? HTTPURLResponse)?.statusCode ?? 0
    }

    @Test func onlyAnHttpsPageComingBackToThisDeviceIsCaught() {
        #expect(SignInPage(Self.page(port: 50_244))?.port == 50_244)
        #expect(SignInPage(Self.page(port: 1455, host: "localhost"))?.host == "localhost")
        for refused in [
            Self.page(port: 50_244).replacingOccurrences(of: "https:", with: "http:"),
            Self.page(port: 50_244, host: "example.test"),
            Self.page(port: 50_244, state: ""),
            "https://auth.example.test/device",
        ] {
            #expect(SignInPage(refused) == nil)
        }
    }

    @Test func theMatchingRequestIsTakenOnceAfterEveryRefusal() async throws {
        let page = try #require(SignInPage(Self.page(port: 50_931)))
        let listener = SignInListener(page: page)
        try await listener.start()
        for wrong in [
            "/elsewhere?state=made-up&code=1", "/callback?code=1", "/callback?state=other&code=1",
            "/callback?state=made-up", "/callback?state=made-up&code=1&code=2",
        ] {
            #expect(try await Self.status(50_931, wrong) == 404)
        }
        #expect(try await Self.status(50_931, "/callback?state=made-up&code=one-time") == 200)
        #expect(try await listener.callback() == "http://127.0.0.1:50931/callback?state=made-up&code=one-time")
        // A second one finds nothing listening.
        await #expect(throws: (any Error).self) {
            try await Self.status(50_931, "/callback?state=made-up&code=again")
        }
        listener.close()
    }

    @Test func aClosedPageTakesNothing() async throws {
        let listener = SignInListener(page: try #require(SignInPage(Self.page(port: 50_932))))
        try await listener.start()
        listener.close()
        await #expect(throws: SignInListener.Failure.closed) { try await listener.callback() }
        await #expect(throws: (any Error).self) {
            try await Self.status(50_932, "/callback?state=made-up&code=1")
        }
    }

    @Test func aTakenPortIsSaid() async throws {
        let page = try #require(SignInPage(Self.page(port: 50_933)))
        let first = SignInListener(page: page)
        try await first.start()
        defer { first.close() }
        let second = SignInListener(page: page)
        await #expect(throws: SignInListener.Failure.portTaken) { try await second.start() }
    }
}
