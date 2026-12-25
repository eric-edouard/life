import Foundation
import LifeAppWire
import LifeWire

/// Steps 5 and 6, what Life reads: the sources and messaging apps setup offers, his ticks, Google's sign-in and Full
/// Disk Access. Their state lives on `Setup` (`Setup.swift`).
extension Setup {
    /// The sources setup offers (`isHiddenInSetup` is the server's), Google first.
    public var sourceIntegrations: [Integration] {
        let all = supervisor.integrations.filter { $0.group == .sources && $0.isHiddenInSetup != true }
        return all.filter { $0.id == "google" } + all.filter { $0.id != "google" }
    }

    /// The messaging integrations setup offers on this Mac, WhatsApp first.
    public var messagingIntegrations: [Integration] {
        let all = supervisor.integrations.filter { $0.group == .messaging }
        return all.filter { $0.id == "network:whatsapp" } + all.filter { $0.id != "network:whatsapp" }
    }

    /// Whether at least one source or messaging app is already turned on.
    public var hasEnabledSources: Bool {
        sourceIntegrations.contains(where: \.isSwitchedOn) || messagingIntegrations.contains(where: \.isSwitchedOn)
    }

    /// Whether Google is signed in: working, or not checked just now (offline), which is no reason to ask again.
    public var isGoogleConnected: Bool {
        let state = supervisor.integrations.first { $0.id == "google" }?.state
        return state == .working || state == .connecting
    }

    /// Whether Google was connected and needs signing in again.
    public var needsGoogleReconnect: Bool {
        let state = supervisor.integrations.first { $0.id == "google" }?.state
        return state == .broken || state == .waitingOnUser
    }

    /// The sources that need Full Disk Access, which macOS grants by hand in System Settings, and the rest.
    public var permissionSources: [Integration] { sourceIntegrations.filter(\.requiresFullDiskAccess) }
    public var otherSources: [Integration] { sourceIntegrations.filter { !$0.requiresFullDiskAccess } }

    /// Whether any messaging app is turned on.
    public var hasEnabledMessaging: Bool { messagingIntegrations.contains(where: \.isSwitchedOn) }

    /// Opens the Mac-native bridge sign-in window for `integration` (WhatsApp, Telegram, LINE, Instagram, Messenger, LinkedIn).
    public func openNetworkSignIn(_ integration: Integration) {
        guard let network = integration.network else { return }
        host.signIn(network, integration.name, integration.isHomeserverMissing == true) { [weak self] in
            Task {
                await self?.readSettings(refreshVoice: false)
                await self?.refresh()
            }
        }
    }

    /// A source's tick: toggles while off, and lets the user untick an unfinished source (`.connecting` / `.waitingOnUser`)
    /// so a skipped permission or empty local store never traps Step 5.
    public func toggle(_ integration: Integration) {
        guard sourceProgress == nil else { return }
        sourceNotice = nil
        rowWhy[integration.id] = nil
        if integration.state == .off {
            guard !savedSourceIDs.contains(integration.id) else { return }
            if ticked.contains(integration.id) { ticked.remove(integration.id) } else { ticked.insert(integration.id) }
            if integration.id == "google", ticked.contains("google"), googleEmail.isEmpty { googleEmail = email }
            persistTicked()
            return
        }
        guard integration.state == .connecting || integration.state == .waitingOnUser,
            integration.sourceName != nil
        else { return }
        savedSourceIDs.remove(integration.id)
        ticked.remove(integration.id)
        persistTicked()
        guard let name = integration.sourceName else { return }
        sourceProgress = "Saving your choices…"
        Task { await disableSource(name) }
    }

    private func disableSource(_ name: String) async {
        defer { sourceProgress = nil }
        guard let fresh = await readAnswer(["settings"], as: SetupSettings.self, operation: .settings),
            let enabled = fresh.sources
        else {
            rowWhy["source:" + name] = "Life couldn’t check your sources. Try again."
            return
        }
        sources = enabled
        guard sources.contains(name) else { return }
        if await writeSetting("sources", sources.filter { $0 != name }) {
            await supervisor.restart()
            await refresh()
        } else {
            rowWhy["source:" + name] = "Life couldn’t save that choice."
        }
    }

    /// The ticked sources, as the integrations read now.
    public var tickedSources: [Integration] {
        sourceIntegrations.filter { ticked.contains($0.id) || savedSourceIDs.contains($0.id) || $0.isSwitchedOn }
    }

    /// Whether any ticked row is still off and needs connecting before advancing.
    private var pendingSources: [Integration] {
        tickedSources.filter { $0.state == .off && !savedSourceIDs.contains($0.id) }
    }
    public var hasFreshTickedSources: Bool { !pendingSources.isEmpty }

    public func skipSources() {
        guard step == .sources, sourceProgress == nil else { return }
        ticked.subtract(pendingSources.map(\.id))
        persistTicked()
        rowWhy.removeAll()
        sourceNotice = nil
        advance()
    }

    public var sourceFeedback: String? {
        if let sourceProgress { return sourceProgress }
        if rowWhy.keys.contains(where: { $0 != "google" }) {
            return "Life couldn’t save all your choices. Try again or skip for now."
        }
        // Google's row, where its address is, already says why.
        if rowWhy["google"] != nil { return nil }
        if !savedSourceIDs.isEmpty { return sourceNotice }
        if sourceNotice != nil { return "Choices saved. Check any remaining permissions or continue." }
        return nil
    }

    /// Whether Full Disk Access is granted: prefers the pre-`init` bootstrap probe on `life app`, falling back to
    /// integration requirements once supervised sources are loaded.
    public var fullDiskAccess: Bool {
        if let granted = supervisor.info?.fullDiskAccess {
            return granted
        }
        return supervisor.integrations.contains { $0.fullDiskAccessRequirement?.done == true }
    }

    /// Re-checks Full Disk Access on demand from Step 2 and explains clearly if macOS still blocks access.
    public func checkFullDiskAccess() async {
        guard !isCheckingFullDiskAccess else { return }
        isCheckingFullDiskAccess = true
        fullDiskAccessWhy = nil
        defer { isCheckingFullDiskAccess = false }
        await refresh()
        if !fullDiskAccess {
            fullDiskAccessWhy =
                supervisor.info?.fullDiskAccess == nil
                ? "Life couldn’t verify Full Disk Access yet. Check System Settings, then try again."
                : "Full Disk Access is still off for Life. Switch Life on in System Settings, then choose Quit & Reopen."
        }
    }

    /// The answer: connects newly ticked sources, or advances even when some sources are still connecting or waiting on
    /// System Settings so Step 5 never dead-ends.
    public var sourcesAnswer: String? {
        let on = tickedSources
        if on.isEmpty { return "Skip for now" }
        let fresh = pendingSources
        if fresh.count == 1, fresh[0].id == "google" { return "Connect Google" }
        if !fresh.isEmpty { return "Connect \(fresh.count)" }
        let pending = on.filter { $0.state == .broken || $0.state == .connecting || $0.state == .waitingOnUser }.count
        return pending > 0 ? "Continue, finish \(pending) later" : "Continue"
    }

    /// Primary button on Step 5: connects newly ticked sources, or advances when none remain to connect.
    public func connectOrAdvance() async {
        guard step == .sources, sourceProgress == nil else { return }
        if hasFreshTickedSources {
            await connect()
        } else {
            advance()
        }
    }

    /// The answer "Connect": Google's consent first (it opens in his browser), then every other ticked row becomes a source
    /// the helper reads, and Life starts again on the settings that say so.
    public func connect() async {
        guard sourceProgress == nil else { return }
        sourceProgress = "Saving your choices…"
        sourceNotice = nil
        defer { sourceProgress = nil }
        var added: [String] = []
        var addedIDs: [String] = []
        var googleConnected = false
        for integration in pendingSources {
            if integration.id == "google" {
                let address = googleEmail.trimmed
                guard address.contains("@") else {
                    rowWhy["google"] = "Enter your Google email address to sign in."
                    continue
                }
                if let why = await signInToGoogle(address) {
                    // It stays ticked with its address, ready to try again: Skip is what leaves it.
                    rowWhy["google"] = why
                    continue
                }
                // `connect-google` already enabled gmail, appointmentsCalendar and todoList; restart picks them up.
                savedSourceIDs.insert("google")
                ticked.remove("google")
                persistTicked()
                googleConnected = true
            } else if let name = integration.sourceName {
                added.append(name)
                addedIDs.append(integration.id)
            }
        }
        // Photos' first day to describe is the gate's default, written with it. A refusal stays on each row, still off.
        do {
            _ = try await addSources(added)
            savedSourceIDs.formUnion(addedIDs)
            ticked.subtract(addedIDs)
            persistTicked()
            for id in addedIDs { rowWhy[id] = nil }
        } catch {
            for id in addedIDs { rowWhy[id] = error.why }
            added = []
        }
        if !added.isEmpty || googleConnected {
            sourceProgress = "Checking access…"
            await supervisor.restart()
        }
        await refresh()
        if !added.isEmpty || googleConnected {
            askForFullDiskAccess()
            sourceNotice = "Choices saved. You can continue while Life checks access."
        }
    }

    /// Connects an additional Google account (e.g. work + personal) after Google is already connected.
    public func connectAnotherGoogle() async {
        guard sourceProgress == nil else { return }
        sourceProgress = "Saving your choices…"
        sourceNotice = nil
        defer { sourceProgress = nil }
        let address = extraGoogle.trimmed
        guard address.contains("@") else {
            rowWhy["google"] = "Enter a Google email address to connect."
            return
        }
        if let why = await signInToGoogle(address) {
            rowWhy["google"] = why
            return
        }
        extraGoogle = ""
        await refresh()
    }

    /// Shown under the Google address before he connects: exact OAuth scopes, defaults, and Workspace admin guidance.
    public static let googleUnverifiedNote =
        "Life reads Gmail and requests permission to send mail, plus Google Calendar, Tasks and Contacts. It uses Google Calendar and Tasks if you haven’t chosen others. Connecting sends nothing. If you use Google Workspace, your admin may need to allow Life."

    /// Shown while `connect-google` waits on his browser, which can take minutes.
    public var googleSignInNote: String? {
        isSigningInToGoogle ? "Finish signing in to Google in your browser…" : nil
    }

    /// One `connect-google` run, marked as running while it lasts; nil once signed in, else the words his row shows.
    public func signInToGoogle(_ address: String) async -> String? {
        isSigningInToGoogle = true
        sourceProgress = "Finish signing in to Google in your browser…"
        defer {
            isSigningInToGoogle = false
            sourceProgress = "Saving your choices…"
            if step == .sources { host.activate() }
        }
        rowWhy["google"] = nil
        let task = Task { await host.run(["connect-google", address]) }
        googleTask = task
        let signedIn = await task.value
        googleTask = nil
        if task.isCancelled && signedIn.code != 0 { return "Sign-in stopped. You can connect Google later." }
        return signedIn.code == 0 ? nil : Self.googleSignInWhy(signedIn.err)
    }

    /// Cancel stops Google's sign-in alone: the other ticked sources are still saved.
    public func cancelGoogleSignIn() { googleTask?.cancel() }

    /// The helper's words for a sign-in that failed (it already turns gog's timeout, cancel and `access_denied` into
    /// plain words, `connect-google.ts`); nothing said, as when the helper itself was stopped, reads the same way.
    internal static func googleSignInWhy(_ err: String) -> String {
        if err.contains("Your Google Workspace admin blocked Life")
            || err.localizedCaseInsensitiveContains("admin_policy_enforced")
            || err.localizedCaseInsensitiveContains("org_internal")
            || err.localizedCaseInsensitiveContains("not authorized to access Google Workspace")
        {
            return
                "Your Google Workspace admin blocked Life. Ask your admin to allow it, or connect a personal Google account."
        }
        if err.contains("didn't grant everything") {
            return "Google needs all the requested permissions. Try again or skip for now."
        }
        if err.contains("Could not check Google permissions") {
            return "Life couldn’t verify Google access. Try again or skip for now."
        }
        return
            "Sign-in wasn’t finished. If you use Google Workspace, your admin may have blocked Life. Try again or skip for now."
    }

    /// One source turned on from the overview, `source:notes` or `network:telegram`: written the one way, then Life starts again to read it. Nil, or why not.
    public func turnOn(_ integration: String) async -> String? {
        let name = String(integration.drop { $0 != ":" }.dropFirst())
        do {
            if try await addSources([name]) { await supervisor.restart() }
            return nil
        } catch { return error.why }
    }

    /// macOS hasn't granted Full Disk Access to what he ticked: System Settings opens beside the window, and the page says
    /// what to switch, then what macOS asks once it is on.
    public func askForFullDiskAccess() {
        let candidates = step == .messaging ? messagingIntegrations.filter(\.isSwitchedOn) : tickedSources
        let waiting = candidates.contains {
            $0.isMissingFullDiskAccess
                && ($0.state == .waitingOnUser || $0.state == .broken || savedSourceIDs.contains($0.id))
        }
        guard waiting, !askedFullDiskAccess else { return }
        askedFullDiskAccess = true
        openFullDiskAccess()
        say = [
            "System Settings opened beside this window. Switch Life on.",
            "If Life isn’t in the list, press + and choose Life in Applications, or drag Life from Finder.",
            "Choose Quit & Reopen when macOS asks: Life comes back right here.",
        ]
    }

    /// Full Disk Access' own pane in System Settings, macOS draws it: never a drawn copy behind it.
    public func openFullDiskAccess() {
        guard
            let url = URL(
                string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
        else { return }
        keep(step)
        persistTicked()
        host.defaults.set(true, forKey: Self.returningFromSettings)
        askedFullDiskAccess = true
        host.open(url)
    }
}

extension Setup {
    /// Whether iMessage is one of the sources: only then is there anything to automate.
    public var readsImessage: Bool {
        supervisor.integrations.contains { $0.id == "source:imessage" && $0.isSwitchedOn }
    }

    /// What the live test proved on this macOS, read from the helper.
    public func readAutomation() async {
        let answer = await host.run(["imessage-automation"])
        if let failure = HelperRead.failure(code: answer.code) {
            supervisor.report(failure, for: .automation)
            automation = .failed("Life couldn't check this Mac.")
            return
        }
        do {
            automation = try AutomationCheck.read(Data(answer.out.utf8))
            supervisor.report(nil, for: .automation)
            switch automation {
            case .proven:
                UsageReporter.shared.recordPermission("automation", state: "granted")
            case .permissions(_, let autoStatus):
                UsageReporter.shared.recordPermission("automation", state: autoStatus == "done" ? "granted" : "denied")
            default:
                break
            }
        } catch {
            supervisor.report(.decode, for: .automation)
            automation = .failed("Life couldn't check this Mac.")
        }
    }

    /// His tap: Accessibility shown first while it is off, else the live test in his chat with himself, each act's
    /// outcome read back. It sends one message to himself and unsends it: his tap is what sends it.
    public func checkAutomation() async {
        automation = .checking
        let done = await host.run(["imessage-automation", "check"])
        guard done.code == 0 else {
            let why = done.err.trimmed
            automation = .failed(why.isEmpty ? "Messages didn't answer. Try again in a moment." : why)
            return
        }
        do { automation = try AutomationCheck.outcome(Data(done.out.utf8)) } catch {
            automation = .failed("Messages didn't answer. Try again in a moment.")
        }
    }

    /// His off: no act runs until he checks again; the test's rows still stay out of memory.
    public func turnAutomationOff() async {
        let done = await host.run(["imessage-automation", "off"])
        if let failure = HelperRead.failure(code: done.code) {
            supervisor.report(failure, for: .automation); automation = .failed("Life couldn't check this Mac."); return
        }
        await readAutomation()
    }
}
