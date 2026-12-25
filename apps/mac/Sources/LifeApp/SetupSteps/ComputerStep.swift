import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 1, this Mac: what it is, whether it can hear his voice itself, and the answer that starts Life.
struct ComputerStep: View {
    let setup: Setup

    var body: some View {
        let progress = setup.host.progress
        let hasMoveFork = setup.supervisor.info?.started != true && !setup.moveSources.isEmpty
        SetupPage(
            setup: setup, answer: hasMoveFork ? nil : setup.computerAnswer, isAnswerOn: !progress.isSaving,
            act: {
                progress.reached(.computer)
                setup.begin()
            }
        ) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question("Welcome to Life") }
            Part(at: 2) {
                Lead("Life keeps your memory on this Mac. Nothing of yours goes anywhere you don’t choose.")
            }
            if !progress.paired {
                VStack(alignment: .leading, spacing: Brand.Spacing.compact) {
                    Toggle("Share setup progress", isOn: Binding(get: { progress.isOn }, set: { progress.set($0) }))
                        .toggleStyle(.switch)
                        .disabled(!progress.isReady || progress.isSaving)
                    PrivacyLine(
                        progress.isOn
                            ? "Until your phone is paired, Life sends steps, outcomes and wait times to its developer via PostHog EU. Your answers and accounts stay private."
                            : "When on, Life sends steps, outcomes and wait times to its developer via PostHog EU until your phone is paired. Your answers and accounts stay private."
                    )
                    if progress.failed {
                        HStack(spacing: Brand.Spacing.s) {
                            Text("Life couldn’t save this choice. Sharing is paused.")
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.flag)
                            Chip(words: progress.lastRequestedOn ? "Turn on" : "Turn off", small: true) {
                                progress.retry()
                            }
                            .disabled(progress.isSaving)
                        }
                    }
                }
            }
            Part(at: 3) {
                Tile {
                    LabeledValue(
                        value: setup.mac?.line ?? (setup.macReadFailed ? "Couldn’t read this Mac" : "Reading this Mac…")
                    ) { Text("This Mac") }
                    if let mac = setup.mac {
                        Sentence(
                            mac.capable
                                ? "This Mac can transcribe recordings locally."
                                : "This Mac can’t transcribe speech locally yet. If you turn on cloud transcription, whole recordings go to Microsoft Azure via OpenRouter with zero retention required."
                        )
                    } else if setup.macReadFailed {
                        Sentence("Life couldn’t read this Mac’s specs. You can still go on.")
                        Chip(words: setup.checkingComputer ? "Checking…" : "Try again", small: true) {
                            retryComputer()
                        }
                        .disabled(setup.checkingComputer)
                    }
                }
            }
            if setup.supervisor.info?.started != true {
                if let existing = setup.moveSources.first {
                    Part(at: 4) {
                        HStack(spacing: Brand.Spacing.s) {
                            Button {
                                progress.reached(.computer)
                                setup.begin()
                            } label: {
                                Tile {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text("Start a new Life")
                                            .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                                        Sentence("Begin from scratch on this Mac.")
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                            .buttonStyle(.plain)
                            .disabled(progress.isSaving)
                            Button {
                                setup.openMove(mode: .arrive, folder: existing.folder)
                            } label: {
                                Tile {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text("Move your existing Life here")
                                            .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                                        Sentence("\(existing.name) · encrypted backup found")
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                } else {
                    Part(at: 4) {
                        QuietChip(words: "I already have a Life") {
                            setup.openMove(mode: .arrive)
                        }
                    }
                }
            }
        }
        .task {
            if setup.supervisor.info?.started != true, !setup.moveSourcesLoaded {
                await setup.discoverMoveSources()
            }
        }
    }

    private func retryComputer() {
        Task { await setup.retryComputer() }
    }
}
