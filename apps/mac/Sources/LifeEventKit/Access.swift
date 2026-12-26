import AppKit
@preconcurrency import ApplicationServices
import AVFoundation
import Carbon
import Contacts
import EventKit
import Foundation
import Photos

// `life-eventkit access status|ask`: what an access card checks on the Mac (apps/server/src/host/platform/mac-access.ts). Run by
// Life, a child of Life.app, so each status and prompt is Life.app's grant. `status` never prompts; `ask --of=<check>`
// shows that permission's prompt and waits for his answer. Full Disk Access and free space are read by Life itself, and
// System Settings' panes are opened by Life with `open`.

/// Checks only the permission for Messages; asking prompts for consent without sending an Apple event.
private func messagesAutomation(ask: Bool = false) -> String {
    let target = NSAppleEventDescriptor(bundleIdentifier: "com.apple.MobileSMS")
    switch AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, ask) {
    case noErr: return "done"
    case OSStatus(errAEEventNotPermitted): return "refused"
    default: return "missing"
    }
}

/// A status in Life's words: `done`, `missing` (never asked), `refused`, or `restricted`.
func accessStatuses() -> [String: String] {
    let photos: String
    switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
    case .authorized: photos = "done"
    case .notDetermined: photos = "missing"
    case .restricted: photos = "restricted"
    default: photos = "refused"
    }
    let contacts: String
    switch CNContactStore.authorizationStatus(for: .contacts) {
    case .authorized: contacts = "done"
    case .notDetermined: contacts = "missing"
    case .restricted: contacts = "restricted"
    default: contacts = "refused"
    }
    let calendars: String
    switch EKEventStore.authorizationStatus(for: .event) {
    case .fullAccess: calendars = "done"
    case .notDetermined, .writeOnly: calendars = "missing"
    case .restricted: calendars = "restricted"
    default: calendars = "refused"
    }
    let reminders: String
    switch EKEventStore.authorizationStatus(for: .reminder) {
    case .fullAccess: reminders = "done"
    case .notDetermined, .writeOnly: reminders = "missing"
    case .restricted: reminders = "restricted"
    default: reminders = "refused"
    }
    let microphone: String
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: microphone = "done"
    case .notDetermined: microphone = "missing"
    case .restricted: microphone = "restricted"
    default: microphone = "refused"
    }
    // Accessibility and Screen Recording have no refused: only System Settings turns them on.
    return [
        "accessibility": AXIsProcessTrusted() ? "done" : "missing",
        "automation": messagesAutomation(),
        "calendars": calendars,
        "contacts": contacts,
        "microphone": microphone,
        "photos": photos,
        "reminders": reminders,
        "screen_recording": CGPreflightScreenCaptureAccess() ? "done" : "missing",
    ]
}

/// Shows `check`'s prompt and waits for his answer (Life gives up after its own limit).
@MainActor func askAccess(_ check: String) async {
    switch check {
    case "photos":
        _ = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
    case "contacts":
        do { _ = try await CNContactStore().requestAccess(for: .contacts) } catch { fail(error.localizedDescription) }
    case "calendars":
        do { _ = try await store.requestFullAccessToEvents() } catch { fail(error.localizedDescription) }
    case "reminders":
        do { _ = try await store.requestFullAccessToReminders() } catch { fail(error.localizedDescription) }
    case "automation":
        if !NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.MobileSMS").isEmpty {
            _ = messagesAutomation(ask: true)
            return
        }
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.MobileSMS") else {
            fail("Messages could not be found")
        }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        configuration.hides = true
        do { _ = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration) } catch {
            fail(error.localizedDescription)
        }
        _ = messagesAutomation(ask: true)
    case "microphone":
        _ = await AVCaptureDevice.requestAccess(for: .audio)
    case "screen_recording":
        // The system's alert the first time only, which lists Life in the pane: nothing to wait for.
        _ = CGRequestScreenCaptureAccess()
    case "accessibility":
        // The system's alert, which opens the pane: nothing to wait for.
        let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
        return
    default:
        fail("no prompt for \(check)")
    }
}

@MainActor func access(_ args: [String]) async {
    switch args.first ?? "" {
    case "status": emit(accessStatuses())
    case "ask": await askAccess(flags(Array(args.dropFirst())).named["of"] ?? "")
    default: fail("usage: life-eventkit access status|ask --of=<check>")
    }
}
