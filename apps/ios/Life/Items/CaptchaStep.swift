import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// The CAPTCHA a site shows in Life's browser on his computer, for him to solve on the card (his "Allow, on the card" of
/// 31 Dec 2026): a sign-in's (`SignInForm`) or a public page's (`PageCaptcha`). Its picture is asked again about once a
/// second and at once after each press, while he looks at it, until `flow` leaves the step.
struct CaptchaStep: View {
    let requestForOwner: RequestForOwner
    let site: String
    /// The Life the card was opened for: every look goes there or nowhere.
    let paired: PairedLife?
    @Binding var flow: SiteSignIn.Flow
    let life: LifeStore
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer

    /// The look on its way: one at a time, finished though he leaves the card.
    @State private var look: Task<Void, Never>?
    /// The picture, decoded once as its look lands.
    @State private var image: UIImage?
    /// A look his computer takes longer over: the site is checking what he did.
    @State private var isChecking = false

    private static let checksAfter: Duration = .seconds(2)
    private static let waitsForPress: Duration = .milliseconds(100)
    private static let waitsPerLook = 10
    private static let pictureMaxPixels = 2048

    static func caption(_ site: String) -> String {
        "Your taps go to \(site), open in Life’s browser on your computer."
    }

    var body: some View {
        let isFollowed: Bool = scenePhase == .active && isTopLayer && paired != nil
        Text("Solve the CAPTCHA to continue").font(.bodyStrong).foregroundStyle(Palette.fg)
        CaptchaPicture(captcha: flow.captcha, image: image, presses: flow.presses, isChecking: isChecking) {
            flow.press(x: $0, y: $1)
        }
        .accessibilityLabel("CAPTCHA from \(site)")
        .accessibilityIdentifier(AID.signInCaptcha(requestForOwner.ref))
        .task(id: isFollowed) { if isFollowed { await follow() } }
    }

    private func follow() async {
        await look?.value
        while flow.step == .captcha, !flow.isDone, !Task.isCancelled, let paired {
            let next = Task { await lookOnce(for: paired) }
            look = next
            await next.value
            for _ in 0..<Self.waitsPerLook where flow.presses.isEmpty && flow.step == .captcha {
                do { try await Task.sleep(for: Self.waitsForPress) } catch { return }
            }
        }
    }

    private func lookOnce(for paired: PairedLife) async {
        let press = flow.presses.first
        let slow = Task {
            do { try await Task.sleep(for: Self.checksAfter) } catch { return }
            isChecking = true
        }
        defer {
            slow.cancel()
            isChecking = false
        }
        do {
            let answer = try await life.solveCaptcha(
                SiteSignIn.CaptchaLook(
                    ref: requestForOwner.ref, cardVersion: requestForOwner.cardVersion, press: press), for: paired)
            if let picture = answer.captcha?.picture {
                image = await ImageDecoding.image(picture, maxPixels: Self.pictureMaxPixels)
            }
            flow.finishLook(answer: answer, after: press)
        } catch {
            flow.failLook(MCPError.of(error), after: press)
        }
    }
}

/// A public page's CAPTCHA on the card of the agent that reads it (`captcha` need): solved, Life closes the card and the
/// agent goes on; ended, why, and another look for as long as the card is open.
struct PageCaptcha: View {
    let requestForOwner: RequestForOwner
    let site: String
    let life: LifeStore
    @State private var flow = SiteSignIn.Flow(step: .captcha)
    @State private var paired: PairedLife?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if flow.isDone {
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.tick, size: 14).accessibilityHidden(true)
                    Text("Done. Life is reading the site again.")
                }
                .font(.line).foregroundStyle(Palette.ok)
            } else {
                if flow.step == .captcha {
                    CaptchaStep(
                        requestForOwner: requestForOwner, site: site, paired: paired, flow: $flow, life: life)
                }
                if let said = flow.said {
                    Text(said).font(.line).foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(AID.signInSaid(requestForOwner.ref))
                }
                if flow.step != .captcha {
                    Button("Try again") { flow = SiteSignIn.Flow(step: .captcha) }
                        .buttonStyle(.pill(.quiet, size: .compact))
                }
            }
        }
        // Whole above Life's field, like a draft he edits.
        .isEditedDraft(flow.step == .captcha && !flow.isDone)
        .onAppear { if paired == nil { paired = life.pairedLife } }
        // Life closed the card, or it changed: the card as it is now.
        .onChange(of: flow.isDone || flow.step != .captcha) { _, isOver in
            if isOver { refresh() }
        }
    }

    private func refresh() { Task { await life.refreshItems() } }
}
