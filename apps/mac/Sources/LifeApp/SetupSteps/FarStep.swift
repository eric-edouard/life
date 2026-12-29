import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

/// Step 7, how far back: what his sources already hold, one range priced in hours and dollars, and his pick as the OK.
struct FarStep: View {
    private static let loadingLimitSeconds: TimeInterval = 5

    let setup: Setup
    @State private var loadingSince: Date = Date()
    @State private var isRechecking: Bool = false

    private func submit() { Task { await setup.submitFar() } }

    private var authorizationNote: String? {
        guard setup.isFarEligible, setup.aiIntegration?.howFarBack?.choices.isEmpty == false else {
            return nil
        }
        return
            "Read by \(setup.aiIntegration?.name ?? "the AI you chose"), on your account. Your pick is your OK: Life never asks again for this."
    }

    var body: some View {
        SetupPage(
            setup: setup, answer: setup.farAnswer, isAnswerOn: !setup.savingFar,
            footerNote: authorizationNote, act: { submit() }
        ) {
            Part(at: 0) { Question("How far back should Life read?") }
            if !setup.isMemoryAIReady {
                Part(at: 1) { loadingFallback }
            } else if !setup.hasReadableConnectedInput {
                Part(at: 1) {
                    Lead("No sources connected yet. Life starts from today, and you can add sources any time.")
                }
            } else {
                Part(at: 1) {
                    Lead(
                        "Life reads in the background, newest first. Background reading runs while your Mac is awake; normal sleep stays on, and you can adjust it later under Keep Mac awake."
                    )
                }
                if let far = setup.aiIntegration?.howFarBack, !far.choices.isEmpty {
                    Part(at: 2) {
                        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                            if !setup.holdingSources.isEmpty {
                                Tile {
                                    ForEach(setup.holdingSources) { integration in
                                        LabeledValue(value: integration.holds ?? "") {
                                            HStack(spacing: Brand.Spacing.s) {
                                                Integration.icon(
                                                    integration.icon, size: Brand.Size.compactIntegrationIcon)
                                                Text(integration.name)
                                            }
                                        }
                                    }
                                }
                            }
                            ranges(far)
                            if setup.canImportWhatsApp {
                                WhatsAppHistoryTile(setup: setup)
                            }
                        }
                    }
                    if let why = setup.saveWhy {
                        Part(at: 3) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
                    }
                } else {
                    if setup.canImportWhatsApp {
                        Part(at: 2) { WhatsAppHistoryTile(setup: setup) }
                    }
                    Part(at: 3) { loadingFallback }
                }
            }
        }
        .onAppear { loadingSince = Date() }
    }

    private var loadingFallback: some View {
        TimelineView(.periodic(from: loadingSince, by: 1)) { context in
            let elapsed = max(0, context.date.timeIntervalSince(loadingSince))
            let timedOut = elapsed >= Self.loadingLimitSeconds && !isRechecking
            VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                if timedOut {
                    Sentence("Couldn’t estimate your history right now.")
                } else {
                    HStack(spacing: Brand.Spacing.row) {
                        Spinner()
                        Text("Reading what your sources hold…")
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(Brand.muted)
                    }
                }
                Sentence("Or skip now so Life starts from today. You can add older history later.")
                HStack(spacing: Brand.Spacing.s) {
                    Chip(words: "Skip to start from today") { setup.advance() }
                    QuietChip(words: isRechecking ? "Checking…" : (timedOut ? "Retry" : "Check again")) {
                        Task {
                            isRechecking = true
                            loadingSince = Date()
                            await setup.supervisor.refreshIntegrations()
                            isRechecking = false
                        }
                    }
                    .disabled(isRechecking)
                }
            }
        }
    }

    /// The three ranges, priced by the helper: Life's pick comes from the server (`choice.pick`).
    private func ranges(_ far: Integration.HowFarBack) -> some View {
        VStack(spacing: Brand.Spacing.s) {
            ForEach(far.choices) { choice in
                let hours = max(1, Int(choice.hours.rounded()))
                OptionCard(
                    title: choice.label,
                    small: hours == 1 ? "about 1 hour" : "about \(hours) hours",
                    fig: choice.usd.map { "about $\(Int($0.rounded()))" } ?? "On your plan",
                    pick: choice.pick == true,
                    chosen: setup.farPicked?.from == choice.from
                ) { setup.select(far: choice.from) }
            }
        }
        .disabled(setup.savingFar)
        .opacity(setup.savingFar ? Brand.Opacity.disabled : Brand.Opacity.opaque)
    }

}
