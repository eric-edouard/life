import LifeTransport
import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// The looks at one browser turn on his computer (`POST /browser-turn`): one at a time, about every second and at once
/// after anything he does. A CAPTCHA on a card and a checkout over the whole screen follow their page the same way; a
/// checkout's page also streams (`stream`), and the looks then only carry what he does and check on it.
@MainActor @Observable final class BrowserTurnLooks {
    typealias Send = @MainActor (BrowserTurn.LookRequest) async throws -> BrowserTurn.Answer

    /// The picture, decoded once as its look lands.
    private(set) var image: UIImage?
    /// A look his computer takes longer over: the site is busy with what he did.
    private(set) var isSlow = false
    private(set) var isTryingAgain = false
    /// The look on its way, finished though he leaves: what he pressed is sent once and its end is known.
    @ObservationIgnored private var look: Task<Void, Never>?
    /// What that look asked, until its answer is here.
    @ObservationIgnored private var asked: BrowserTurn.LookRequest?
    @ObservationIgnored private var isDue = false
    @ObservationIgnored private let live = BrowserTurnLive()
    /// The newest picture of the stream not decoded yet; one it overtook is never drawn.
    @ObservationIgnored private var nextFrame: Data?
    @ObservationIgnored private var drawing: Task<Void, Never>?

    private static let slowAfter: Duration = .seconds(2)
    private static let waitsForAction: Duration = .milliseconds(50)
    private static let waitsPerLook = 20
    /// While the page streams.
    private static let waitsPerCheck = 200
    /// A window still changing size opens one stream, for the size it ends on.
    private static let sizeSettles: Duration = .milliseconds(200)
    private static let pictureMaxPixels = 2048

    /// Follows the page until the turn ends or the caller's task does.
    func follow(
        _ turn: Binding<BrowserTurn.Flow>, of card: RequestForOwner,
        viewport: () -> BrowserTurn.Viewport? = { nil }, send: @escaping Send,
        onEnded: (BrowserTurn.Outcome, String?) -> Void = { _, _ in }
    ) async {
        await look?.value
        while turn.wrappedValue.isActive, !Task.isCancelled {
            let action = turn.wrappedValue.actions.first
            let request = BrowserTurn.LookRequest(
                ref: card.ref, cardVersion: card.cardVersion, action: action, viewport: viewport())
            (isDue, asked) = (false, request)
            let next = Task { await lookOnce(request, turn, send) }
            look = next
            await next.value
            if !turn.wrappedValue.isActive, let ended = turn.wrappedValue.endedOutcome {
                onEnded(ended, turn.wrappedValue.said)
                return
            }
            var waits = 0
            while !isDue, turn.wrappedValue.actions.isEmpty,
                waits < (live.isLive ? Self.waitsPerCheck : Self.waitsPerLook)
            {
                do { try await Task.sleep(for: Self.waitsForAction) } catch { return }
                waits += 1
            }
        }
    }

    /// The page as it moves, beside `follow`, until the caller's task ends. Without it the looks carry the page alone.
    func stream(_ turn: Binding<BrowserTurn.Flow>, open: @escaping BrowserTurnLive.Open) async {
        if live.heardCount > 0 {
            do { try await Task.sleep(for: Self.sizeSettles) } catch { return }
        }
        await live.run(open) { heard in
            switch heard {
            case .state(let view):
                isSlow = false
                turn.wrappedValue.finishLook(answer: .init(outcome: .waiting, why: "", view: view), after: nil)
            case .frame(let picture):
                isSlow = false
                nextFrame = picture
                if drawing == nil { drawing = Task { await drawFrames() } }
            // The next look says whether the turn ended with it, and how.
            case .ended: isDue = true
            }
        }
    }

    private func drawFrames() async {
        while let frame = nextFrame {
            nextFrame = nil
            if let decoded = await ImageDecoding.image(frame, maxPixels: Self.pictureMaxPixels) { image = decoded }
        }
        drawing = nil
    }

    /// Something other than his fingers changed the page or its room: the next look goes now.
    func lookNow() { isDue = true }

    /// He acted: a look that only reads is given up, so what he did leaves at once.
    func giveWay(to actions: [BrowserTurn.Action]) {
        if asked?.givesWay(to: actions) == true { look?.cancel() }
    }

    /// His "Try again" once his computer is out of reach: a look still hanging gives way to a new one.
    func tryAgain() {
        (isTryingAgain, isDue) = (true, true)
        look?.cancel()
    }

    private func lookOnce(
        _ request: BrowserTurn.LookRequest, _ turn: Binding<BrowserTurn.Flow>, _ send: Send
    ) async {
        let heardBefore = live.heardCount
        let slow = Task {
            do { try await Task.sleep(for: Self.slowAfter) } catch { return }
            isSlow = live.heardCount == heardBefore
        }
        defer {
            slow.cancel()
            (isSlow, asked) = (false, nil)
        }
        do {
            var answer = try await send(request)
            asked = nil
            var decoded: UIImage?
            if let picture = answer.view?.picture, picture != turn.wrappedValue.view?.picture || image == nil {
                decoded = await ImageDecoding.image(picture, maxPixels: Self.pictureMaxPixels)
            }
            if live.heardCount != heardBefore, image != nil, turn.wrappedValue.view != nil, answer.outcome == .waiting {
                // The stream showed the page since: this look's picture of it is the older one.
                answer = .init(outcome: .waiting, why: "", applied: answer.applied)
            } else if let decoded {
                image = decoded
            }
            turn.wrappedValue.finishLook(answer: answer, after: request.action)
        } catch {
            let failure = MCPError.of(error)
            // Given up for what he did, or for the one his Try again starts: no news of the connection.
            if request.action == nil, failure == .cancelled || Task.isCancelled { return }
            if !BrowserTurn.endsTurn(failure) { live.drop() }
            turn.wrappedValue.failLook(failure, after: request.action)
        }
        isTryingAgain = false
    }
}
