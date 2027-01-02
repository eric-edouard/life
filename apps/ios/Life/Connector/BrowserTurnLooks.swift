import LifeTransport
import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// The looks at one browser turn on his computer (`POST /browser-turn`): one at a time, about every second and at once
/// after anything he does. A CAPTCHA on a card and a checkout over the whole screen follow their page the same way.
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

    private static let slowAfter: Duration = .seconds(2)
    private static let waitsForAction: Duration = .milliseconds(50)
    private static let waitsPerLook = 20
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
            for _ in 0..<Self.waitsPerLook where !isDue && turn.wrappedValue.actions.isEmpty {
                do { try await Task.sleep(for: Self.waitsForAction) } catch { return }
            }
        }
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
        let slow = Task {
            do { try await Task.sleep(for: Self.slowAfter) } catch { return }
            isSlow = true
        }
        defer {
            slow.cancel()
            (isSlow, asked) = (false, nil)
        }
        do {
            let answer = try await send(request)
            asked = nil
            if let picture = answer.view?.picture, picture != turn.wrappedValue.view?.picture || image == nil,
                let decoded = await ImageDecoding.image(picture, maxPixels: Self.pictureMaxPixels)
            {
                image = decoded
            }
            turn.wrappedValue.finishLook(answer: answer, after: request.action)
        } catch {
            let failure = MCPError.of(error)
            // Given up for what he did, or for the one his Try again starts: no news of the connection.
            if request.action == nil, failure == .cancelled || Task.isCancelled { return }
            turn.wrappedValue.failLook(failure, after: request.action)
        }
        isTryingAgain = false
    }
}
