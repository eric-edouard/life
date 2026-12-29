import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Testing
import Timeline

@testable import Capture

@Suite struct RecordingMachine {
    private let t0 = Date(timeIntervalSince1970: 1_750_000_000)

    private func recordingMachine() -> RecordingControl {
        var machine = RecordingControl()
        _ = machine.handle(.telemetry(.recording, at: t0, answersControl: false))
        return machine
    }

    @Test func pauseIsPendingUntilTheStatusReplyConfirmsIt() {
        var machine = recordingMachine()
        #expect(machine.handle(.requested(.pause, at: t0)) == [.send(.stopRecording), .confirmByStatusQuery])
        #expect(machine.state == .pauseRequested(pendingSince: t0))
        // Unsolicited telemetry (or a successful write) is not a confirmation.
        _ = machine.handle(.telemetry(.notRecording, at: t0, answersControl: false))
        #expect(machine.state == .pauseRequested(pendingSince: t0))
        let effects = machine.handle(.telemetry(.notRecording, at: t0 + 1, answersControl: true))
        #expect(machine.state == .paused(confirmedAt: t0 + 1))
        #expect(!effects.contains(.alertUnexpectedStop), "a deliberate pause is never a failure")
    }

    @Test func unconfirmedPauseFailsInsteadOfSucceeding() {
        var machine = recordingMachine()
        _ = machine.handle(.requested(.pause, at: t0))
        _ = machine.handle(.confirmationTimedOut(at: t0 + 10))
        #expect(machine.state == .failed(.unconfirmed(.pause), at: t0 + 10))
        _ = machine.handle(.telemetry(.recording, at: t0 + 20, answersControl: false))
        #expect(machine.state == .failed(.unconfirmed(.pause), at: t0 + 10), "a late RECORDING confirms the failure")
        #expect(machine.lastObserved == Observed(.recording, at: t0 + 20), "and still tells the truth")
        _ = machine.handle(.connectionLost)
        _ = machine.handle(.telemetry(.recording, at: t0 + 30, answersControl: false))
        #expect(machine.state == .failed(.unconfirmed(.pause), at: t0 + 10), "a reconnect doesn't meet the request")
    }

    @Test func aFailedRequestClearsOnlyWhenTheOwnerIsServed() {
        // The Pendant paused late: NOT_RECORDING alone may be a silence, its flash says idle mode.
        var machine = recordingMachine()
        _ = machine.handle(.requested(.pause, at: t0))
        _ = machine.handle(.confirmationTimedOut(at: t0 + 10))
        _ = machine.handle(.telemetry(.notRecording, at: t0 + 20, answersControl: false))
        #expect(machine.state == .failed(.unconfirmed(.pause), at: t0 + 10))
        #expect(machine.handle(.flash(Observed(false, at: t0 + 20))) == [.confirmed(.paused, at: t0 + 20)])
        #expect(machine.state == .paused(confirmedAt: t0 + 20))
        // The owner asks again, or the other way.
        machine = recordingMachine()
        _ = machine.handle(.requested(.pause, at: t0))
        _ = machine.handle(.confirmationTimedOut(at: t0 + 10))
        #expect(machine.handle(.requested(.resume, at: t0 + 20)) == [.send(.startRecording), .confirmByStatusQuery])
        #expect(machine.state == .resumeRequested(pendingSince: t0 + 20))
        // The owner holds the button: the Pendant's answer to that is the truth.
        machine = recordingMachine()
        _ = machine.handle(.requested(.pause, at: t0))
        _ = machine.handle(.confirmationTimedOut(at: t0 + 10))
        _ = machine.handle(.firmwareToggle(at: t0 + 20))
        _ = machine.handle(.telemetry(.recording, at: t0 + 21, answersControl: false))
        #expect(machine.state == .recording(confirmedAt: t0 + 21))
    }

    @Test func rejectedCommandFails() {
        var machine = recordingMachine()
        _ = machine.handle(.requested(.pause, at: t0))
        _ = machine.handle(.commandRejected("busy", at: t0 + 1))
        #expect(machine.state == .failed(.rejected(.pause, "busy"), at: t0 + 1))
    }

    @Test func longPressIsReflectedNeverReversed() {
        var machine = recordingMachine()
        #expect(machine.handle(.firmwareToggle(at: t0)) == [.refreshStatus])
        let effects = machine.handle(.telemetry(.notRecording, at: t0 + 1, answersControl: false))
        #expect(effects == [.confirmed(.paused, at: t0 + 1)], "no command and no alert")
        #expect(machine.state == .paused(confirmedAt: t0 + 1))
    }

    @Test func detectorPausesAreNeverAPause() {
        var machine = recordingMachine()
        // The firmware reports NOT_RECORDING at every silence, then RECORDING when sound comes back.
        for second in stride(from: 5.0, to: 60, by: 10) {
            #expect(machine.handle(.telemetry(.notRecording, at: t0 + second, answersControl: false)).isEmpty)
            #expect(machine.state == .recording(confirmedAt: t0 + second))
            #expect(machine.lastObserved?.value == .recording, "recording stays on; the silence is the sound line's")
            #expect(machine.handle(.telemetry(.recording, at: t0 + second + 5, answersControl: false)).isEmpty)
        }
    }

    @Test func idleModeNobodyAskedForAlertsOnce() {
        var machine = recordingMachine()
        _ = machine.handle(.telemetry(.notRecording, at: t0 + 1, answersControl: false))
        // The flash then shows the firmware switching to idle mode, with no press or command seen.
        #expect(
            machine.handle(.flash(Observed(false, at: t0 + 2)))
                == [.alertUnexpectedStop, .confirmed(.paused, at: t0 + 1)])
        #expect(machine.handle(.telemetry(.notRecording, at: t0 + 40, answersControl: false)).isEmpty)
    }

    @Test func firstReportInASilenceWaitsForTheFlash() {
        var quiet = RecordingControl()
        #expect(quiet.handle(.telemetry(.notRecording, at: t0, answersControl: false)).isEmpty)
        #expect(quiet.state == .unknown, "a detector pause and a real pause look the same here")
        #expect(quiet.handle(.flash(Observed(true, at: t0 - 20))).isEmpty)
        #expect(quiet.state == .recording(confirmedAt: t0))

        var idle = RecordingControl()
        _ = idle.handle(.telemetry(.notRecording, at: t0, answersControl: false))
        #expect(idle.handle(.flash(Observed(false, at: t0 - 600))) == [.confirmed(.paused, at: t0)])
        #expect(idle.state == .paused(confirmedAt: t0))

        var blank = RecordingControl()
        _ = blank.handle(.telemetry(.notRecording, at: t0, answersControl: false))
        _ = blank.handle(.flash(nil))
        #expect(blank.state == .unknown, "a silent night leaves nothing on flash: no evidence is no pause")
    }

    @Test func aDrainThatSaysNothingKeepsTheModeFromBefore() {
        var quiet = recordingMachine()
        _ = quiet.handle(.connectionLost)
        _ = quiet.handle(.telemetry(.notRecording, at: t0 + 600, answersControl: false))
        #expect(quiet.handle(.flash(nil)).isEmpty)
        #expect(quiet.state == .recording(confirmedAt: t0 + 600), "still on, the detector is just quiet")

        var paused = recordingMachine()
        _ = paused.handle(.requested(.pause, at: t0 + 1))
        _ = paused.handle(.telemetry(.notRecording, at: t0 + 2, answersControl: true))
        _ = paused.handle(.connectionLost)
        _ = paused.handle(.connectionLost)
        _ = paused.handle(.telemetry(.notRecording, at: t0 + 600, answersControl: false))
        _ = paused.handle(.flash(nil))
        #expect(paused.state == .paused(confirmedAt: t0 + 600), "still paused, across two reconnects")
    }

    @Test func replayedHistoryNeverOverridesNewerEvidence() {
        var machine = recordingMachine()
        _ = machine.handle(.telemetry(.notRecording, at: t0 + 5, answersControl: false))
        // An idle switch from an hour ago, re-sent by an observe-mode drain.
        #expect(machine.handle(.flash(Observed(false, at: t0 - 3600))).isEmpty)
        #expect(machine.state == .recording(confirmedAt: t0 + 5))
    }

    @Test func aNewConnectionLearnsTheModeAfresh() {
        var machine = recordingMachine()
        _ = machine.handle(.connectionLost)
        // A long press while out of reach is possible: the earlier "on" no longer counts.
        _ = machine.handle(.telemetry(.notRecording, at: t0 + 600, answersControl: false))
        #expect(machine.state == .unknown)
    }

    @Test func disconnectKeepsLastKnown() {
        var machine = recordingMachine()
        _ = machine.handle(.connectionLost)
        #expect(machine.state == .unknown)
        #expect(machine.lastObserved == Observed(.recording, at: t0))
    }

    @Test func onlyAConfirmedPauseIsAPause() {
        // The server's grouping splits at the pauses the timeline carries: only confirmed ones.
        func pauses(_ effects: [RecordingEffect]) -> Int {
            effects.count { if case .confirmed = $0 { true } else { false } }
        }
        var machine = recordingMachine()
        var effects = machine.handle(.requested(.pause, at: t0 + 61))
        effects += machine.handle(.confirmationTimedOut(at: t0 + 62))
        #expect(pauses(effects) == 0, "an unconfirmed request is not a pause")

        effects = machine.handle(.requested(.pause, at: t0 + 63))
        effects += machine.handle(.telemetry(.notRecording, at: t0 + 64, answersControl: true))
        #expect(pauses(effects) == 1)
    }

    @Test func listeningIsRecordingWithTheDetectorWaiting() {
        var machine = RecordingControl()
        _ = machine.handle(.telemetry(.listening, at: t0, answersControl: false))
        #expect(machine.state == .recording(confirmedAt: t0))
        _ = machine.handle(.telemetry(.notRecording, at: t0 + 5, answersControl: false))
        #expect(machine.state == .recording(confirmedAt: t0 + 5))
    }

    @Test func aResumeConfirmedByListeningIsLastKnownAsRecording() {
        var machine = RecordingControl()
        _ = machine.handle(.requested(.resume, at: t0))
        _ = machine.handle(.telemetry(.listening, at: t0 + 1, answersControl: true))
        #expect(machine.lastObserved == Observed(.recording, at: t0 + 1))
    }

    @Test func aStateLifeDoesNotKnowIsLastKnownAsUnrecognized() {
        var machine = recordingMachine()
        _ = machine.handle(.telemetry(.unknown(9), at: t0 + 1, answersControl: false))
        #expect(machine.state == .unknown)
        #expect(machine.lastObserved == Observed(.unrecognized(9), at: t0 + 1))
    }
}

@Suite(.timeLimit(.minutes(1))) struct RecordingWithPendant {
    @Test func pauseAndResumeAreConfirmedByTheDevice() async {
        let harness = Harness(.observe)
        await harness.run {
            #expect(await eventually { await harness.status().recording.isRecording })
            await harness.coordinator.requestPause()
            #expect(await eventually { await harness.status().recording.isPaused })
            #expect(await harness.fake.isRecording == false)
            #expect(await harness.status().incidents.isEmpty)
            await harness.coordinator.requestResume()
            #expect(await eventually { await harness.status().recording.isRecording })
        }
    }

    @Test func firmwareLongPressIsNotUndone() async {
        let harness = Harness(.observe)
        await harness.run {
            #expect(await eventually { await harness.status().recording.isRecording })
            await harness.fake.longPress()
            #expect(await eventually { await harness.status().recording.isPaused })
        }
        let controls = await harness.fake.commands.filter { $0 == .startRecording || $0 == .stopRecording }
        #expect(controls.isEmpty)
        #expect(await harness.fake.isRecording == false)
        #expect(await harness.status().incidents.isEmpty)
    }

    @Test func resumeDuringALongCatchUpIsWrittenAndConfirmedAtOnce() async throws {
        // Backlog of 80 pages, recording paused by a hold before the phone connected: the report says
        // NOT_RECORDING and only the end of the drain could say why.
        let harness = Harness(.observe)
        await harness.fake.longPress()
        await harness.fake.record(pages: 80)
        await harness.fake.holdStream(afterSendingPages: 10)
        let newest = 100 + UInt64(await harness.fake.flash.count) - 1
        await harness.run {
            #expect(
                await eventually {
                    if case .downloading(let progress) = await harness.status().sync {
                        progress.received >= 10
                    } else {
                        false
                    }
                })
            #expect(await harness.status().recording == .unknown, "the screen says Checking… here")
            await harness.coordinator.requestResume()
            #expect(await harness.fake.commands.contains(.startRecording))
            #expect(await harness.fake.isRecording)
            #expect(await eventually { await harness.status().recording.isRecording })
            if case .downloading = await harness.status().sync {
            } else {
                Issue.record("confirmed mid-drain, not after it: \(await harness.status().sync)")
            }
            await harness.fake.releaseStream()
            #expect(await eventually(.seconds(20)) { await harness.status().sync.isCaughtUp })
        }
        let base = await harness.sink.base
        let stored = await harness.sink.pages.map { $0.key.index - base }
        #expect(Set(100...newest).isSubset(of: Set(stored)), "no page lost")
        #expect(await harness.sink.duplicates == 0, "none sent twice")
        #expect(await harness.status().recording.isRecording, "the wake on flash agrees with the confirmation")
        #expect(await harness.fake.commands.filter { $0 == .startRecording }.count == 1)
    }

    @Test func firmwareThatIgnoresTheCommandLeavesItUnconfirmed() async {
        // The deadline outlasts the one reply to the confirmation query, and no re-check is in flight when it passes.
        let harness = Harness(.observe, confirmationPollInterval: .seconds(120))
        await harness.fake.setIgnoresRecordingCommands(true)
        await harness.run {
            #expect(await eventually { await harness.status().recording.isRecording })
            await harness.coordinator.requestPause()
            #expect(
                await harness.eventuallyAfter(.seconds(61)) {
                    if case .failed(.unconfirmed(.pause), _) = await harness.status().recording { true } else { false }
                })
            // A re-check answered after the deadline, still recording: it confirms the failure.
            let failedAt = harness.clock.date
            await harness.advanceClock(by: .seconds(1))
            #expect(
                await eventually {
                    await harness.coordinator.refreshStatus()
                    return await harness.status().storage.map { $0.at > failedAt } ?? false
                })
            #expect(await harness.status().lastKnownRecording?.value == .recording)
            if case .failed(.unconfirmed(.pause), _) = await harness.status().recording {
            } else {
                Issue.record("the late report cleared the failure: \(await harness.status().recording)")
            }
        }
        #expect(await harness.status().incidents.contains(.recordingControlFailed(.unconfirmed(.pause))))
    }

    @Test func retryingAFailedPauseClearsTheAlert() async {
        let harness = Harness(.observe, confirmationPollInterval: .seconds(120))
        await harness.fake.setIgnoresRecordingCommands(true)
        await harness.run {
            #expect(await eventually { await harness.status().recording.isRecording })
            await harness.coordinator.requestPause()
            #expect(await harness.eventuallyAfter(.seconds(61)) { !(await harness.status().incidents.isEmpty) })
            await harness.fake.setIgnoresRecordingCommands(false)
            await harness.coordinator.requestPause()
            #expect(await eventually { await harness.status().recording.isPaused })
            #expect(await harness.status().incidents.isEmpty)
        }
    }

    @Test func shortPressNeverTogglesRecordingEvenWhilePaused() async {
        let harness = Harness(.observe)
        let received: Task<[PressEvent], Never> = Task { () -> [PressEvent] in
            var presses: [PressEvent] = []
            for await press in harness.coordinator.shortPresses {
                presses.append(press)
                if presses.count == 2 { break }
            }
            return presses
        }
        await harness.run {
            #expect(await eventually { await harness.status().recording.isRecording })
            await harness.fake.pressButton(at: harness.clock.date)
            await harness.quiesce()
            #expect(await harness.status().recording.isRecording, "a short press while recording changes nothing")
            await harness.coordinator.requestPause()
            #expect(await eventually { await harness.status().recording.isPaused })
            await harness.advanceClock(by: .seconds(4))
            let startsBefore: Int = await harness.fake.commands.filter { $0 == .startRecording }.count
            await harness.fake.pressButton(at: harness.clock.date)
            // Short press while paused must NEVER resume recording or send startRecording.
            await harness.quiesce()
            #expect(await harness.status().recording.isPaused)
            #expect(await harness.fake.isRecording == false)
            #expect(await harness.fake.commands.filter { $0 == .startRecording }.count == startsBefore)
        }
        let presses: [PressEvent] = await received.value
        #expect(presses.count == 2)
        #expect(presses[0].mode == .recording)
        #expect(presses[1].mode == .paused)
    }

    @Test func pressSilenceCheckReturnsWritingPageOnlyOnNumberedNotRecording() async {
        let harness = Harness(.observe)
        await harness.fake.record(pages: 1)
        await harness.run {
            #expect(await eventually { await harness.status().recording.isRecording })
            #expect(await eventually { if case .caughtUp = await harness.status().sync { true } else { false } })
            await harness.quiesce()
            // While RECORDING, silence check returns nil (must wait for open page).
            let whileRecording = await harness.coordinator.checkPressSilence()
            #expect(whileRecording == nil)

            // When NOT_RECORDING (silence or paused), numbered reply returns writing page.
            await harness.fake.longPress()
            #expect(await eventually { await harness.status().recording.isPaused })
            await harness.quiesce()
            let writingPage = await harness.coordinator.checkPressSilence()
            #expect(writingPage != nil)
        }
    }

    @Test func savedModeIsFallbackOnlySoRelaunchWithToggledModeNeverClaimsWrong() {
        let t0 = Date(timeIntervalSince1970: 1_750_000_000)
        // Relaunched with saved paused mode: before drain finishes, state stays unknown (never paused).
        var untouched = RecordingControl(before: Observed(false, at: t0 - 300))
        #expect(untouched.state == .unknown)
        _ = untouched.handle(.telemetry(.notRecording, at: t0, answersControl: false))
        #expect(untouched.state == .unknown, "saved mode never claims paused before a drain finishes")
        _ = untouched.handle(.flash(nil))
        #expect(untouched.state == .paused(confirmedAt: t0), "drain with no evidence falls back to saved paused")

        // Relaunched with saved paused mode, but long-pressed to resume while dead: fresh flash wins.
        var resumedWhileDead = RecordingControl(before: Observed(false, at: t0 - 300))
        _ = resumedWhileDead.handle(.telemetry(.notRecording, at: t0, answersControl: false))
        _ = resumedWhileDead.handle(.flash(Observed(true, at: t0 - 10)))
        #expect(resumedWhileDead.state == .recording(confirmedAt: t0))

        // Relaunched with saved recording mode, but long-pressed to pause while dead: fresh flash wins.
        var pausedWhileDead = RecordingControl(before: Observed(true, at: t0 - 300))
        _ = pausedWhileDead.handle(.telemetry(.notRecording, at: t0, answersControl: false))
        _ = pausedWhileDead.handle(.flash(Observed(false, at: t0 - 10)))
        #expect(pausedWhileDead.state == .paused(confirmedAt: t0))
    }
}
