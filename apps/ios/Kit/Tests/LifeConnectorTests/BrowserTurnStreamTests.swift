import Foundation
import LifeWire
import MacLink
import Synchronization
import Testing

@testable import LifeTransport

private func frame(_ kind: UInt8, _ content: Data) -> Data {
    withUnsafeBytes(of: UInt32(content.count + 1).bigEndian) { Data($0) } + [kind] + content
}

private let stateJSON = Data(
    #"{"generation":"p1:390x700","width":390,"height":700,"host":"shop.example","url":"https://shop.example/pay","isSecure":true,"isPopup":false,"canGoBack":false,"canFillCard":true,"focusedField":{"inputType":"email","rect":{"x":1,"y":2,"width":3,"height":4}}}"#
        .utf8)
private let endJSON = Data(#"{"outcome":"closed","why":"Opened on another device."}"#.utf8)
private let page = BrowserTurn.View(generation: "p1:390x700", width: 390, height: 700, host: "shop.example")

@MainActor @Suite(.timeLimit(.minutes(1))) struct BrowserTurnStreamTests {
    @Test func framesAreReadWhereverTheirBytesAreCut() throws {
        let bytes =
            frame(1, stateJSON) + frame(9, Data("later".utf8)) + frame(2, Data([0xff, 0xd8, 0x00]))
            + frame(5, endJSON)
        for size in [1, 3, 7, bytes.count] {
            var parser = BrowserTurnStream.Parser()
            var heard: [BrowserTurnStream.Heard] = []
            for start in stride(from: 0, to: bytes.count, by: size) {
                heard += try parser.take(bytes.subdata(in: start..<min(start + size, bytes.count)))
            }
            try #require(heard.count == 3, "a later Life's kind is skipped")
            guard case .state(let view) = heard[0] else {
                Issue.record("no state")
                return
            }
            #expect(view.generation == "p1:390x700")
            #expect(view.picture == nil)
            #expect(view.canFillCard == true)
            #expect(view.focusedField?.inputType == .email)
            #expect(heard[1] == .frame(Data([0xff, 0xd8, 0x00])))
            #expect(heard[2] == .ended(.init(outcome: .closed, why: "Opened on another device.")))
        }
    }

    @Test func whatIsNoFrameIsRefused() {
        for head in [Data([0, 0, 0, 0]), Data([0x7f, 0xff, 0xff, 0xff])] {
            var parser = BrowserTurnStream.Parser()
            #expect(throws: MCPError.self) { try parser.take(head) }
        }
        var parser = BrowserTurnStream.Parser()
        #expect(throws: (any Error).self) { try parser.take(frame(1, Data("{".utf8))) }
    }

    @Test func theStreamAsksForThePageAtItsSizeAndAnOlderLifeEndsTheAsking() async throws {
        let host = newHost()
        let credentials = credentials(host: host)
        let isOlder = Mutex(false)
        let session = Stub.session(host: host) { request in
            #expect(request.url.path == "/browser-turn/stream")
            #expect(request.url.query() == "ref=dec_1&cardVersion=v1&width=390&height=700")
            if isOlder.withLock({ $0 }) { return Reply(status: 404) }
            let bytes = frame(1, stateJSON) + frame(2, Data([1, 2, 3]))
            return Reply(
                headers: ["content-type": "application/octet-stream"], chunks: [bytes.prefix(9), bytes.dropFirst(9)])
        }
        let life = LifeSession(
            store: MemoryStore(credentials), oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
        let heard = Mutex<[BrowserTurnStream.Heard]>([])
        func stream() async throws {
            try await api.streamBrowserTurn(
                ref: "dec_1", cardVersion: "v1", viewport: .init(width: 390, height: 700),
                for: PairingTarget(credentials.endpoint)
            ) { one in heard.withLock { $0.append(one) } }
        }
        try await stream()
        #expect(heard.withLock { $0.count } == 2)
        #expect(heard.withLock { $0.last } == .frame(Data([1, 2, 3])))

        isOlder.withLock { $0 = true }
        var failure: MCPError?
        do { try await stream() } catch { failure = MCPError.of(error) }
        #expect(BrowserTurn.endsTurn(try #require(failure)), "no reason to ask again")
    }

    @Test func aComputerThatCantStreamIsAskedOnce() async {
        let live = BrowserTurnLive(again: .milliseconds(1))
        var opened = 0
        await live.run { _ in
            opened += 1
            throw MCPError.failed("Life answered 404.")
        } hear: { _ in
            Issue.record("nothing to hear")
        }
        #expect(opened == 1)
        #expect(!live.isLive, "the looks carry the page")
    }

    @Test func aDropOpensItAgainAndItsEndDoesNot() async {
        let live = BrowserTurnLive(again: .milliseconds(1))
        var opened = 0
        var heard: [BrowserTurnStream.Heard] = []
        await live.run { hear in
            opened += 1
            hear(.state(page))
            if opened == 1 { throw MCPError.streamDropped }
            hear(.ended(.init(outcome: .closed, why: "")))
            // Held open by his computer: the end alone is enough.
            try await Task.sleep(for: .seconds(600))
        } hear: { one in
            heard.append(one)
            if case .state = one { #expect(live.isLive) }
        }
        #expect(opened == 2)
        #expect(heard == [.state(page), .state(page), .ended(.init(outcome: .closed, why: ""))])
        #expect(!live.isLive)
    }

    @Test func aDeadConnectionIsLetGoAndLeavingEndsIt() async throws {
        let live = BrowserTurnLive(again: .milliseconds(1))
        var opened = 0
        let run = Task {
            await live.run { hear in
                opened += 1
                hear(.state(page))
                try await Task.sleep(for: .seconds(600))
            } hear: { _ in
            }
        }
        try await until { live.isLive }
        live.drop()
        #expect(!live.isLive)
        try await until { opened == 2 && live.isLive }
        run.cancel()
        await run.value
        #expect(!live.isLive)
        #expect(opened == 2)
    }

    /// The stream shows another page while his tap is on its way: what he tapped since on the new one is still sent.
    @Test func aTapOnThePageTheStreamBroughtOutlivesTheAnswerToAnEarlierOne() {
        func look(_ generation: String) -> BrowserTurn.Answer {
            .init(outcome: .waiting, why: "", view: .init(generation: generation, width: 390, height: 700))
        }
        var flow = BrowserTurn.Flow()
        flow.finishLook(answer: look("a"), after: nil)
        flow.press(x: 1, y: 1)
        let sent = flow.actions[0]
        flow.finishLook(answer: look("b"), after: nil)
        flow.press(x: 2, y: 2)
        flow.finishLook(answer: .init(outcome: .waiting, why: ""), after: sent)
        #expect(flow.actions == [.press(generation: "b", x: 2, y: 2)])
        #expect(flow.view?.generation == "b", "an answer with no page keeps the one shown")
    }
}
