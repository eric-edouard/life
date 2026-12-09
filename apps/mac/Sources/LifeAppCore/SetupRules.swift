import Foundation

/// The ten steps of setup, in the order he meets them, each drawn by its own view (`SetupSteps.swift`) and skipped once
/// its answer is known.
public enum SetupStep: String, CaseIterable, Sendable {
  case computer
  case you
  case ai
  case langs
  case sources
  case messaging
  case far
  case backup
  case phone
  case address

  /// The step shown: the one he reached, or, once its answer is known, the next one still unanswered (`live` holds the
  /// steps whose answer he still has to give, in order).
  public static func shown(reached: SetupStep, live: [SetupStep]) -> SetupStep {
    guard let at = allCases.firstIndex(of: reached) else { return live.first ?? .phone }
    return allCases[at...].first { live.contains($0) } ?? live.first ?? .phone
  }

  /// The live step `by` steps from `step`, held to the first and last; nil when `step` isn't live.
  public static func moved(from step: SetupStep, by: Int, live: [SetupStep]) -> SetupStep? {
    guard let at = live.firstIndex(of: step) else { return nil }
    return live[min(max(at + by, 0), live.count - 1)]
  }
}

/// Voice's language mode (its `transcriber` switch, the words `life voice language-mode` takes): all on this Mac,
/// ElevenLabs for the languages this Mac can't hear (`speech` routes those turns only), or ElevenLabs whole.
public enum LanguageMode: String, Sendable {
  case local
  case speech
  case scribe

  /// The mode his ticked languages need: ElevenLabs whole when this Mac can't hear locally or Other is ticked.
  public static func of(ticked: Set<String>, local: [String], isCapable: Bool) -> LanguageMode {
    if !isCapable || ticked.contains("Other") { return .scribe }
    return ticked.allSatisfy(local.contains) ? .local : .speech
  }
}

/// His phone number as setup takes it.
public enum PhoneNumber {
  /// Strips spaces and punctuation from a phone input.
  public static func cleaned(_ raw: String) -> String {
    raw.trimmed.replacingOccurrences(of: #"[\s().-]+"#, with: "", options: .regularExpression)
  }

  /// Whether what he typed can't be a phone: blank is fine (it is optional); else E.164 (`+<6–15 digits>`) once cleaned.
  public static func isInvalid(_ raw: String) -> Bool {
    guard !raw.trimmed.isEmpty else { return false }
    return cleaned(raw).wholeMatch(of: /^\+\d{6,15}$/) == nil
  }
}

extension String {
  /// The words without the blank lines a command's output carries.
  public var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
