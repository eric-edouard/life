import Foundation
import LifeAppWire
import Observation

/// The last step's state: his Life's web address on hostedbyme.app (design `docs/design/2026-12-09-web-address`). The
/// name the gateway keeps for this Mac is the default; "Pick my own" makes the name a field, each name he stops on checked
/// by the relay, then Continue takes it, each stage ticking as it passes. Every answer is the gateway's
/// (`/web-address`): the app only filters what he types.
@MainActor @Observable
public final class WebAddressPicker {
    /// Where the name he typed stands.
    public enum Check: Equatable {
        case none
        case checking
        case answered(WebAddressCheck)
        /// The gateway or the relay didn't answer: he can try again or keep the shown name.
        case unreachable
    }

    /// Where the step is after Continue.
    public enum Phase: Equatable {
        case picking
        case making
        case ready(address: String)
        /// The address comes once the phone proves the install: the gateway signs up by itself.
        case waiting
        /// Not finished now, whatever the cause (offline, no answer, no certificate yet): Life finishes it by itself.
        case later
    }

    private let supervisor: Supervisor
    private let progress: SetupProgress?
    /// The name the gateway keeps for this Mac (the random one, or a pick waiting on the phone), without its domain; nil
    /// once this Mac has a permanent address, or while the gateway doesn't say.
    public var shown: String?
    /// The assigned address (`https://<name>.hostedbyme.app`), even before its certificate is ready; nil until signed up.
    public var currentAddress: String?
    /// The assigned address once its certificate is valid and unexpired; nil while still provisioning or expired.
    public var readyAddress: String?
    /// Whether the assigned address has a certificate whose expiry has passed.
    public var isExpired = false
    /// Whether the current random address can still be renamed once via `changeWebAddress`.
    public var canChange = false
    /// His earlier pick, while it waits on the phone: Continue asks for it by its name, or a random one would replace it.
    public private(set) var customPick: String?
    /// A one-time rename currently finishing on the relay/certificate.
    public var pendingName: String?
    /// His own name rather than the shown one.
    public var isOwn = false
    public var name = ""
    public var check = Check.none
    public var phase = Phase.picking
    /// The stages a pick has passed, ticked as they come.
    public var passed: Set<WebAddressPickLine.Stage> = []
    /// The relay's refusal of the name he picked, at Continue: he picks another.
    public var refused: String?
    /// Requested replacement URL while renaming an existing random address, so reading the old address never masquerades as success.
    private var requestedRenameAddress: String?
    /// Monotonic counter so a late `read()` answer never overwrites a newer read or pick.
    private var readGeneration = 0
    private var checking: Task<Void, Never>?

    public init(
        supervisor: Supervisor,
        progress: SetupProgress? = nil,
        gateway: (@MainActor () -> (any WebAddressGateway)?)? = nil
    ) {
        self.supervisor = supervisor
        self.progress = progress
        self.gateway = gateway ?? { supervisor.info?.status }
    }

    /// The gateway's web address asks: the status reads' own (`Status`), a fake in tests.
    private let gateway: @MainActor () -> (any WebAddressGateway)?
    private var status: (any WebAddressGateway)? { gateway() }

    /// The domain every web address ends in (the setup catalog's).
    public var suffix: String { supervisor.info?.setup.addressSuffix ?? "" }

    /// Whether the most recent `read()` failed to reach the gateway (distinct from affirmatively having no pickable name).
    public var lastReadFailed = false
    /// Whether a web-address status read is currently in flight.
    public internal(set) var isReading = false
    /// Whether at least one post-init read completed (distinguishes initial loading from an absent address).
    public internal(set) var hasReadOnce = false

    /// What the gateway says of this Mac's address, read when setup opens and when the phone pairs.
    @discardableResult
    public func read() async -> Bool {
        // Before init the gateway is not running; that is normal first-run setup.
        guard supervisor.info?.started == true else {
            lastReadFailed = false
            isReading = false
            return true
        }
        readGeneration += 1
        let generation = readGeneration
        isReading = true
        guard let answer = await status?.webAddress() else {
            guard generation == readGeneration else { return false }
            isReading = false
            lastReadFailed = true
            hasReadOnce = true
            supervisor.report(.unreachable, for: .webAddress)
            return false
        }
        guard generation == readGeneration else { return false }
        isReading = false
        lastReadFailed = false
        hasReadOnce = true
        supervisor.report(nil, for: .webAddress)
        let now = supervisor.now()
        let ready = answer.readyAddress(asOf: now)
        currentAddress = answer.address
        readyAddress = ready
        isExpired = answer.isExpired(asOf: now)
        canChange = answer.canChange == true
        pendingName = answer.pendingName
        customPick = answer.customPick
        if let address = answer.address {
            let label =
                address
                .replacing("https://", with: "")
                .replacing(suffix, with: "")
            shown = canChange && pendingName == nil && !label.isEmpty ? label : nil
            let renameMatches =
                requestedRenameAddress == nil || ready == requestedRenameAddress
            if let ready, pendingName == nil, renameMatches, !canChange || phase != .picking {
                requestedRenameAddress = nil
                phase = .ready(address: ready)
            } else if ready == nil, case .ready = phase {
                phase = .picking
            }
        } else {
            shown = answer.name.map { $0.replacing(suffix, with: "") }
            if case .ready = phase {
                phase = .picking
            }
        }
        return true
    }

    /// He tapped "Pick my own": the name becomes the field, empty.
    public func pickOwn() {
        isOwn = true
        refused = nil
        type("")
    }

    /// Back to the shown name.
    public func keepShown() {
        stop()
        isOwn = false
        name = ""
        check = .none
        refused = nil
        requestedRenameAddress = nil
    }

    /// His earlier pick waits and nothing is claimed yet: a random name can still take its place.
    public var canUseRandom: Bool { currentAddress == nil && customPick != nil }

    /// "Use random name": his earlier pick is let go, and Life asks for a random one.
    public func pickRandom() async {
        customPick = nil
        shown = nil
        keepShown()
        await pick()
    }

    static let checkDebounce: Duration = .milliseconds(450)

    /// A keystroke: the name as a name can be typed, then checked once he stops for 450 ms (the relay takes 60 checks a
    /// minute from a Mac). An answer for a name he has since changed is dropped with its task.
    public func type(_ raw: String) {
        let typed = WebAddressName.typed(raw)
        guard typed != name || check == .none || check == .unreachable else { return }
        name = typed
        refused = nil
        checking?.cancel()
        guard !typed.isEmpty else {
            check = .none
            return
        }
        check = .checking
        checking = Task {
            do { try await Task.sleep(for: Self.checkDebounce) } catch { return }
            guard !Task.isCancelled else { return }
            let answer = await status?.checkWebAddress(typed)
            guard !Task.isCancelled else { return }
            check = answer.map(Check.answered) ?? .unreachable
        }
    }

    /// "Try again" after the relay didn't answer.
    public func retry() {
        check = .none
        type(name)
    }

    /// The window closed or the step left: no check runs for it.
    public func stop() { checking?.cancel() }

    public enum StageState { case done, now, later }

    public func stageState(_ stage: WebAddressPickLine.Stage, after before: WebAddressPickLine.Stage?) -> StageState {
        passed.contains(stage) ? .done : before.map(passed.contains) ?? true ? .now : .later
    }
    public var answer: String { isOwn && check == .answered(.free) ? "Use this name" : "Continue" }

    /// Continue goes: the shown name, an empty field, or a name the relay said is free.
    public var canContinue: Bool { !isOwn || name.isEmpty || check == .answered(.free) }

    /// The words that go back to the shown name.
    public var keepWords: String {
        currentAddress != nil
            ? "Keep current address" : customPick.map { "Keep \($0)" } ?? "Use random name"
    }

    /// Nothing was read yet: there is no address to show, and none to keep.
    public var isUnread: Bool { (lastReadFailed || isReading) && shown == nil && currentAddress == nil }

    /// The name Continue takes, as the plate shows it.
    public var picked: String? { isOwn && !name.isEmpty ? name : shown }

    /// The address copy confirmation and its 1.5-second reset.
    public private(set) var copied = false
    /// Shows the address copy confirmation.
    public func showCopied() {
        copied = true
        Task {
            do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
            copied = false
        }
    }

    /// Continue: when an address already exists, keeping it finishes cleanly without calling `pickName`, while a new
    /// custom name calls `changeWebAddress` (`op: "change"`). Before registration, calls `pickWebAddress`.
    public func pick() async {
        stop()
        readGeneration += 1
        isReading = false
        if currentAddress != nil {
            if !isOwn || name.isEmpty {
                requestedRenameAddress = nil
                phase = readyAddress.map { .ready(address: $0) } ?? .later
                return
            }
            passed = []
            phase = .making
            requestedRenameAddress = "https://\(name)\(suffix)"
            guard let status else {
                phase = .later
                return
            }
            var gotRefused = false
            await status.changeWebAddress(name) { [self] line in
                switch line {
                case .stage(let s): passed.insert(s)
                case .done(let address):
                    currentAddress = address
                    readyAddress = address
                    isExpired = false
                    canChange = false
                    pendingName = nil
                    requestedRenameAddress = nil
                    phase = .ready(address: address)
                case .waiting: phase = .waiting
                case .refused(let why):
                    gotRefused = true
                    refused = why
                    check = .none
                    phase = .picking
                case .error: phase = .later
                }
            }
            if phase == .making { phase = .later }
            if phase == .later || gotRefused {
                await read()
                if gotRefused {
                    if pendingName != nil {
                        // Temporary refusal (e.g. "too many requests") retains pendingName on the server.
                        phase = .later
                    } else {
                        requestedRenameAddress = nil
                    }
                }
            }
            return
        }
        requestedRenameAddress = nil
        passed = []
        phase = .making
        let end = progress?.start(.webAddressPick, at: .address)
        guard let status else {
            phase = .later
            end?(.failed)
            return
        }
        await status.pickWebAddress(isOwn && !name.isEmpty ? name : customPick) { [self] line in
            switch line {
            case .stage(let s): passed.insert(s)
            case .done(let address):
                currentAddress = address
                readyAddress = address
                isExpired = false
                phase = .ready(address: address)
            case .waiting: phase = .waiting
            case .refused(let why):
                refused = why
                check = .none
                phase = .picking
            case .error: phase = .later
            }
        }
        if phase == .making { phase = .later }
        // The gateway may have made it anyway (a sign-up the phone's proof started): its status says.
        if phase == .later { await read() }
        switch phase {
        case .ready, .waiting: end?(.ok)
        case .later, .picking, .making: end?(.failed)
        }
    }
}

/// The gateway's web address asks (`/web-address`): what the picker reads, checks, picks and renames through.
public protocol WebAddressGateway: Sendable {
    func webAddress() async -> WebAddressStatus?
    func checkWebAddress(_ name: String) async -> WebAddressCheck?
    func pickWebAddress(_ name: String?, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async
    func changeWebAddress(_ name: String, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async
}

extension WebAddressGateway {
    @preconcurrency
    public func changeWebAddress(_ name: String, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        await line(.error("Renaming is not supported here."))
    }
}

extension Status: WebAddressGateway {}
