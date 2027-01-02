import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// One shared inline browser-turn step on a card (`POST /browser-turn`): used identically by a sign-in's CAPTCHA
/// (`SignInForm`) and a public page's CAPTCHA (`PageBrowserTurn`). Polls about once a second and immediately after
/// every tap or drag while visible, keeping the picture stable until the turn finishes.
struct BrowserTurnStep: View {
    let requestForOwner: RequestForOwner
    let site: String
    /// The Life the card was opened for: every look goes there or nowhere.
    let paired: PairedLife?
    @Binding var turn: BrowserTurn.Flow
    let life: LifeStore
    var onEnded: ((BrowserTurn.Outcome, String?) -> Void)? = nil
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer

    /// The look on its way: one at a time, finished though he leaves the card.
    @State private var look: Task<Void, Never>?
    /// The picture, decoded once as its look lands.
    @State private var image: UIImage?
    /// A look his computer takes longer over: the site is checking what he did.
    @State private var isChecking = false

    private static let checksAfter: Duration = .seconds(2)
    private static let waitsForAction: Duration = .milliseconds(100)
    private static let waitsPerLook = 10
    private static let pictureMaxPixels = 2048

    static func caption(_ site: String) -> String {
        "Your taps go to \(site), open in Life’s browser on your computer."
    }

    var body: some View {
        let isFollowed: Bool = scenePhase == .active && isTopLayer && paired != nil
        Text("Solve the CAPTCHA to continue").font(.bodyStrong).foregroundStyle(Palette.fg)
        BrowserTurnSurface(
            view: turn.view, image: image, actions: turn.actions, isChecking: isChecking,
            onPress: { turn.press(x: $0, y: $1) },
            onDrag: { turn.drag(fromX: $0, fromY: $1, toX: $2, toY: $3) }
        )
        .accessibilityLabel("CAPTCHA from \(site)")
        .accessibilityIdentifier(AID.signInCaptcha(requestForOwner.ref))
        .task(id: isFollowed) { if isFollowed { await follow() } }
    }

    private func follow() async {
        await look?.value
        while turn.isActive, !turn.isDone, !Task.isCancelled, let paired {
            let next = Task { await lookOnce(for: paired) }
            look = next
            await next.value
            for _ in 0..<Self.waitsPerLook where turn.actions.isEmpty && turn.isActive && !turn.isDone {
                do { try await Task.sleep(for: Self.waitsForAction) } catch { return }
            }
        }
    }

    private func lookOnce(for paired: PairedLife) async {
        let action = turn.actions.first
        let slow = Task {
            do { try await Task.sleep(for: Self.checksAfter) } catch { return }
            isChecking = true
        }
        defer {
            slow.cancel()
            isChecking = false
        }
        do {
            let answer = try await life.browserTurn(
                BrowserTurn.LookRequest(
                    ref: requestForOwner.ref, cardVersion: requestForOwner.cardVersion, action: action),
                for: paired)
            if let picture = answer.view?.picture {
                image = await ImageDecoding.image(picture, maxPixels: Self.pictureMaxPixels)
            }
            turn.finishLook(answer: answer, after: action)
            if !turn.isActive, let outcome = turn.endedOutcome {
                onEnded?(outcome, answer.why.isEmpty ? nil : answer.why)
            }
        } catch {
            let failure = MCPError.of(error)
            turn.failLook(failure, after: action)
            if !turn.isActive, let outcome = turn.endedOutcome {
                onEnded?(outcome, failure.reason)
            }
        }
    }
}

/// A public page's browser turn on the card of the agent that reads it (`captcha` need): solved, Life closes the card
/// and the agent goes on; ended, why, and another look for as long as the card is open.
struct PageBrowserTurn: View {
    let requestForOwner: RequestForOwner
    let site: String
    let life: LifeStore
    @State private var turn = BrowserTurn.Flow()
    @State private var paired: PairedLife?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if turn.isDone {
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.tick, size: 14).accessibilityHidden(true)
                    Text("Done. Life is reading the site again.")
                }
                .font(.line).foregroundStyle(Palette.ok)
            } else {
                if turn.isActive {
                    BrowserTurnStep(
                        requestForOwner: requestForOwner, site: site, paired: paired, turn: $turn, life: life)
                }
                if let said = turn.said {
                    Text(said).font(.line).foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(AID.signInSaid(requestForOwner.ref))
                }
                if !turn.isActive {
                    Button("Try again") { turn = BrowserTurn.Flow() }
                        .buttonStyle(.pill(.quiet, size: .compact))
                }
            }
        }
        // Whole above Life's field, like a draft he edits.
        .isEditedDraft(turn.isActive && !turn.isDone)
        .onAppear { if paired == nil { paired = life.pairedLife } }
        // Life closed the card, or it changed: the card as it is now.
        .onChange(of: turn.isDone || !turn.isActive) { _, isOver in
            if isOver { refresh() }
        }
    }

    private func refresh() { Task { await life.refreshItems() } }
}
