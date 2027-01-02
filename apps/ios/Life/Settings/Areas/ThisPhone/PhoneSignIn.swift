import AuthenticationServices
import LifeNavigation
import LifeSettingsMeta
import LifeOnboarding
import LifeUI
import LifeWire
import SwiftUI
import UIKit

extension MacStep {
    /// A sign-in this phone does itself, while it is his to do.
    var signsInHere: Bool { ComputerSignInOffer.steps.contains(id) && status.needsHim }

    var signInOpening: OutsideThread.SetupStepOpening { .init(id: id, isRepair: status == .broken) }
}

/// The system's sign-in sheet, over one listener for the page's last redirect. The sheet shares Safari's cookies, so
/// he is often signed in already.
final class SignInSheet: NSObject, ASWebAuthenticationPresentationContextProviding {
    enum End: Error {
        case portTaken, left, away, tooLong, cancelled

        /// Nil: the page that asked is gone, so there is nothing to say.
        var words: String? {
            switch self {
            case .portTaken: "Another app on this \(DestinationCopy.device) is in the way. Finish at your computer."
            case .left: "Sign-in wasn’t finished. Try again."
            case .away: "Sign-in stopped while you were away. Try again."
            case .tooLong: "That took too long. Try again."
            case .cancelled: nil
            }
        }
    }

    private static let limit = Duration.seconds(300)

    private var ended: End?

    func callback(of page: SignInPage) async throws -> String {
        let listener = SignInListener(page: page)
        do { try await listener.start() } catch { throw End.portTaken }
        ended = nil
        // The scheme is never used: the page ends on this phone's own listener.
        let sheet = ASWebAuthenticationSession(url: page.url, callback: .customScheme("life-sign-in")) {
            @Sendable _, _ in listener.close()
        }
        sheet.presentationContextProvider = self
        // A short look at another app keeps the listener; iOS ends the grace itself.
        let grace = UIApplication.shared.beginBackgroundTask { [weak self] in self?.end(.away, listener) }
        let timer = Task {
            do { try await Task.sleep(for: Self.limit) } catch { return }
            end(.tooLong, listener)
        }
        defer {
            timer.cancel()
            sheet.cancel()
            listener.close()
            UIApplication.shared.endBackgroundTask(grace)
        }
        guard sheet.start() else { throw End.left }
        do { return try await listener.callback() } catch {
            throw Task.isCancelled ? End.cancelled : ended ?? End.left
        }
    }

    private func end(_ why: End, _ listener: SignInListener) {
        ended = why
        listener.close()
    }

    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        // A sheet starts from a tap, so a window is up.
        return scenes.compactMap(\.keyWindow).first ?? UIWindow(windowScene: scenes[0])
    }
}

/// A sign-in to an AI account or Google, done on this phone. Where it can't be, the computer's own window.
struct PhoneSignIn: View {
    let stage: ComputerStepStage
    /// `agents` or `google`.
    let step: String
    /// His tap that led here already asked to sign in.
    let opensAtOnce: Bool
    /// From Google accounts: the account to sign in to again, empty for one more.
    var googleAddress: String?
    @Binding var isSigningIn: Bool
    /// To the computer's window instead, opened there when he asked.
    let atComputer: (Bool) -> Void
    let onDone: () -> Void
    @Environment(LifeStore.self) private var life
    @State private var sheet = SignInSheet()
    @State private var offer: ComputerSignInOffer?
    @State private var address = ""
    @State private var failure: String?
    @State private var signing: Task<Void, Never>?
    /// The computer finished it; its next read of the step may lag.
    @State private var isIn = false

    private var isGoogle: Bool { step == "google" }

    var body: some View {
        SetupStage(
            title: title, lead: isIn ? "You’re signed in." : lead,
            address: isGoogle && offer != nil && !isIn && !isKnown ? $address : nil, failure: failure,
            button: isIn ? "Done" : button, isBusy: !isIn && (offer == nil || isSigningIn), id: AID.finishAct,
            act: { if isIn { onDone() } else { signInToFirst() } }, others: isIn ? [] : others
        ) {
            LaptopPicture(screen: .life)
                .frame(maxWidth: Metrics.Settings.finishLaptop)
                .accessibilityHidden(true)
        }
        .task { await read() }
        .onDisappear { signing?.cancel() }
    }

    /// The page already says which account.
    private var isKnown: Bool { googleAddress?.isEmpty == false }

    private var title: String {
        guard let googleAddress else { return stage.title }
        return isKnown ? googleAddress : isIn ? address : "Which Google address?"
    }

    private var lead: String {
        googleAddress == nil ? stage.lead : "Google’s own page opens next, on this \(DestinationCopy.device)."
    }

    private var accounts: [ComputerSignInOffer.Account] { offer?.accounts ?? [] }

    private var button: String {
        if !isGoogle, accounts.count > 1, let first = accounts.first { return "Sign in to \(first.label)" }
        return "Sign in"
    }

    private var others: [SetupChoice] {
        let more = isGoogle ? [] : Array(accounts.dropFirst())
        return more.map { account in SetupChoice(words: "Sign in to \(account.label)") { signIn(account.id) } }
            + [SetupChoice(words: "Finish at my computer") { atComputer(true) }]
    }

    private func read() async {
        guard offer == nil else { return }
        let read = await life.readComputerSignIn()
        guard !Task.isCancelled else { return }
        guard let read, isGoogle || !read.accounts.isEmpty else {
            atComputer(opensAtOnce)
            return
        }
        (offer, address) = (read, googleAddress ?? read.googleAddress ?? "")
        // One account and he already tapped Sign in: nothing left to choose.
        if opensAtOnce, !isGoogle, read.accounts.count == 1 { signInToFirst() }
    }

    private func signInToFirst() {
        if !isGoogle {
            if let account = accounts.first { signIn(account.id) }
            return
        }
        let typed = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard typed.contains("@") else {
            failure = "Type your Google address first."
            return
        }
        start(["address": typed, "what": step])
    }

    private func signIn(_ account: String) { start(["account": account, "what": step]) }

    private func start(_ body: [String: String]) {
        guard signing == nil else { return }
        (isSigningIn, failure) = (true, nil)
        signing = Task {
            switch await life.signInOnThisPhone(body, on: sheet) {
            // Once the step reads done, its own page says so.
            case .done:
                isIn = true
                Haptics.play(.success)
                await life.refreshSettings()
            case .atComputer: atComputer(true)
            case .failed(let why): failure = why
            case .stopped: break
            }
            (signing, isSigningIn) = (nil, false)
        }
    }
}
