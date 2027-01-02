import LifeNavigation
import LifeReadState
import LifeSettingsCore
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

extension SettingsView.StorageEncryption {
    var words: String {
        switch state {
        case "on": "On"
        case "off": "Off"
        case "waiting": "Waiting for approval"
        case "encrypting": "Encrypting"
        case "partial": "Partly encrypted"
        default: "Unknown"
        }
    }

    var statusColor: Color {
        switch state {
        case "on": Palette.ok
        case "off": Palette.flag
        default: Palette.muted
        }
    }

    var problem: String? {
        switch reason {
        case "unverified": "Back up this computer first."
        case "old_backup": "Your last backup is too old."
        case "space": "Free up \(sizeOf(missingBytes ?? 0)) on your computer first."
        case "key_not_saved": "Save your recovery key first."
        case "no_backup", "no_voice_backup", "key", "key_unreadable": "Turn on backup first."
        case "approval": "Not approved on your computer"
        case "unsupported_os", "unsupported_filesystem": cannotEncrypt ?? "Encryption isn’t available on this computer."
        case "pending_restart": "Restart your computer first."
        case nil: nil
        default: "Life couldn’t copy its files."
        }
    }
}

private func sizeOf(_ bytes: Int64) -> String {
    ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
}

struct EncryptionSheet: View {
    let life: LifeStore
    let close: () -> Void
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.scenePhase) private var phase
    @State private var password = ""
    @State private var target: PairedLife?
    @Environment(OutsideThreadDoor.self) private var door
    @State private var busy = false
    @State private var note: String?
    @State private var window: EncryptionWindow = PhoneServices.canUnlockComputer ? .local : .checking

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let state = settings.value?.storageEncryption {
                if window != .remote
                    && (state.state == "on" || (state.state == "off" && state.problem == nil && note == nil))
                {
                    StoragePicture(locked: state.state == "on")
                }
                Text("Encryption").font(.settingsFigure).foregroundStyle(Palette.fg)
                if state.mac == true && window == .remote {
                    LabeledContent("Computer") { Text(state.words).foregroundStyle(state.statusColor) }
                        .foregroundStyle(Palette.fg)
                    if state.state == "off" { Text("Turn it on in Life on your phone.") }
                } else if state.state == "waiting" {
                    LabeledContent("Computer") { Text(state.words) }.foregroundStyle(Palette.fg)
                } else if state.state == "on" {
                    if state.asksAtRestart == true {
                        Text(
                            "Life’s files are encrypted. After a restart, your computer may show a window asking for a password to open them. You can close it: Life opens them by itself."
                        )
                    } else {
                        Text("Life’s files are encrypted. Restarts work as before, with nothing to type.")
                    }
                    LabeledContent("Computer") { Text("On").foregroundStyle(state.statusColor) }.foregroundStyle(
                        Palette.fg)
                    if state.asksAtRestart == true {
                        if PhoneServices.canUnlockComputer {
                            Text("Approve once with your computer’s password, and it stops asking.")
                            approval("Stop asking")
                        } else {
                            Text("Stop it from Life on your phone.")
                        }
                    }
                    if let bytes = state.originalBytes {
                        LabeledContent("Unencrypted original") {
                            Text("Still here, \(sizeOf(bytes))").foregroundStyle(Palette.flag)
                        }.foregroundStyle(Palette.fg)
                        Text(
                            "The original can still be read by anyone who copies it. Delete it once Life has restarted and made a new backup."
                        )
                        if window == .local, let swap = state.swappedAt {
                            Button("Delete original") { confirm(swap) }.buttonStyle(.pill(.quiet))
                        }
                    }
                } else if state.state == "encrypting" {
                    LabeledContent("Computer") {
                        Text("Encrypting. Life comes back by itself.").foregroundStyle(state.statusColor)
                    }.foregroundStyle(Palette.fg)
                } else {
                    if let problem = note ?? state.problem {
                        if state.failed == true || note != nil { Text("Nothing changed. Life is running as before.") }
                        LabeledContent("Computer") { Text(state.words).foregroundStyle(state.statusColor) }
                            .foregroundStyle(Palette.fg)
                        Text(problem).foregroundStyle(Palette.fg)
                    } else if state.state == "off", state.mac == true {
                        Text("Life’s files on this computer can be read by anyone who copies them.")
                        Text(
                            PhoneServices.canUnlockComputer
                                ? "Approve once with your computer’s password. Life stops while it encrypts."
                                : "Turn it on in Life on your phone.")
                    } else {
                        LabeledContent("Computer") { Text(state.words).foregroundStyle(state.statusColor) }
                            .foregroundStyle(Palette.fg)
                    }
                    if PhoneServices.canUnlockComputer, state.canEncrypt == true {
                        approval(state.problem == nil && note == nil ? "Encrypt Life’s files" : "Try again")
                    } else if window == .local, state.mac == true, state.canEncrypt != true,
                        state.cannotEncrypt == nil
                    {
                        Button("Try again", action: refresh).buttonStyle(.pill(.filled))
                    }
                }
                if busy { Spinner(size: .small) }
                if let note, state.state == "on" { Text(note) }
            } else {
                Text("Unknown")
            }
        }
        .font(.titleLight).foregroundStyle(Palette.muted).disabled(busy)
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .onChange(of: phase) { if phase == .background { password = "" } }
        .onDisappear { password = "" }
        .task(id: busy) { await followMove() }
    }

    @ViewBuilder private func approval(_ label: String) -> some View {
        if !life.isMacPasswordKept {
            SignInField(prompt: "Computer password", text: $password, content: .password, isSecret: true)
        }
        Button(label) { submit(nil) }
            .buttonStyle(.pill(.filled))
            .disabled(!life.isMacPasswordKept && password.isEmpty)
    }

    private func confirm(_ swap: Int64) {
        door.open(
            .confirm(
                .init(
                    title: "Delete original?", message: "This can’t be undone.",
                    action: "Delete original", isDestructive: true
                ) { submit(swap) }), zoom: .system)
    }

    private func refresh() { Task { await life.refreshSettings() } }

    private func followMove() async {
        if target == nil { target = life.pairedLife }
        let end = ContinuousClock.now + .seconds(3600)
        repeat {
            if window != .local, let target {
                window = await life.isHostWindow(for: target.target) ? .local : .remote
            }
            await life.refreshSettings()
            let storage = settings.value?.storageEncryption
            guard window.shouldRefresh(mac: target != nil && storage?.mac == true, busy: busy, state: storage?.state)
            else { return }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
        } while ContinuousClock.now < end
    }

    private func submit(_ swap: Int64?) {
        guard !busy, let target, target.generation == life.pairedLife?.generation else { return }
        busy = true
        note = nil
        let typed = password.isEmpty ? nil : password
        password = ""
        Task {
            defer { busy = false }
            do {
                if swap == nil {
                    guard let link = life.pairedComputer else { throw MCPError.notPaired }
                    var reported = false
                    var wasUpdating = false
                    let answer = try await life.vault.macPassword.approve(
                        typed: typed, link: link,
                        reason: settings.value?.storageEncryption?.asksAtRestart == true
                            ? "Stop your computer asking for a password" : "Encrypt Life’s files", keepTyped: false
                    ) { secret in
                        let result = try await life.changeEncryption(
                            password: secret, deleteOriginal: nil, for: target.target)
                        reported = result.outcome == "reported"
                        wasUpdating = result.outcome == "busy"
                        if result.outcome == "wrongPassword" { return .refused }
                        return result.outcome == "accepted" ? .accepted : .notAsked
                    }
                    if !reported, answer != .sent(.accepted) {
                        note =
                            wasUpdating
                            ? "Life was updating" : answer == .sent(.refused) ? "Wrong password" : "Not approved"
                    }
                } else {
                    let result = try await life.changeEncryption(
                        password: nil, deleteOriginal: swap, for: target.target)
                    if let bytes = result.freedBytes {
                        note = "Freed \(sizeOf(bytes))"
                    } else if result.outcome != "accepted", result.outcome != "reported" {
                        note = result.outcome == "busy" ? "Life was updating" : "Not approved"
                    }
                }
            } catch { note = MCPError.of(error).reason }
            await life.refreshSettings()
        }
    }
}

private struct StoragePicture: View {
    let locked: Bool
    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 200, y: size.height / 132)
            func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat, _ color: Color) {
                context.fill(
                    Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r), with: .color(color))
            }
            box(18, 0, 164, 112, 11, Palette.faint)
            box(25, 7, 150, 98, 5, Palette.bg)
            box(0, 112, 200, 12, 6, Palette.faint)
            if locked {
                box(86, 31, 28, 38, 14, Palette.ok)
                box(91, 36, 18, 32, 9, Palette.bg)
                box(80, 53, 40, 30, 7, Palette.ok)
            } else {
                for (i, width) in [76, 58, 68].enumerated() {
                    box(62, CGFloat(34 + i * 15), CGFloat(width), 7, 3.5, Palette.faint)
                }
            }
        }
        .aspectRatio(200.0 / 132, contentMode: .fit)
        // The desktop sheet opens at 400 points tall. Leave the action in view.
        .frame(maxWidth: RootView.showsDetailBesideRoot ? 96 : 200)
        .scaleEffect(0.85)
        .frame(maxWidth: .infinity)
        .accessibilityHidden(true)
    }
}
