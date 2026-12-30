import Foundation

/// Active filter selection for the live-voice picker.
public struct LiveVoiceFilter: Equatable, Hashable, Sendable {
    /// Primary language code (e.g. `"fr"`, `"en"`); `nil` means "Any language" (voices with no `language`).
    public var language: String?
    public var gender: LiveVoiceVoice.Gender?
    public var pitch: LiveVoiceVoice.Pitch?
    public var place: String?

    public init(
        language: String? = nil,
        gender: LiveVoiceVoice.Gender? = nil,
        pitch: LiveVoiceVoice.Pitch? = nil,
        place: String? = nil
    ) {
        self.language = language
        self.gender = gender
        self.pitch = pitch
        self.place = place
    }

    public var hasSecondaryFilters: Bool {
        gender != nil || pitch != nil || place != nil
    }

    public mutating func setLanguage(_ next: String?) {
        language = next
        clearSecondary()
    }

    public mutating func clearSecondary() {
        gender = nil
        pitch = nil
        place = nil
    }

    public mutating func toggleGender(_ value: LiveVoiceVoice.Gender) {
        gender = gender == value ? nil : value
    }

    public mutating func togglePitch(_ value: LiveVoiceVoice.Pitch) {
        pitch = pitch == value ? nil : value
    }

    public mutating func togglePlace(_ value: String) {
        place = place == value ? nil : value
    }
}

/// Pure language grouping, filtering, chip generation, and row formatting for `LiveVoiceVoice` lists.
public enum LiveVoiceCatalog {
    public struct LanguageGroup: Equatable, Hashable, Sendable, Identifiable {
        /// Primary language code (`"fr"`, `"en"`, …), or `nil` for "Any language".
        public let code: String?
        public let name: String
        public let subtitle: String?
        public let count: Int

        public var id: String { code ?? "*" }

        public init(code: String?, name: String, subtitle: String? = nil, count: Int) {
            self.code = code
            self.name = name
            self.subtitle = subtitle
            self.count = count
        }
    }

    public static let anyLanguageName = "Any language"
    public static let anyLanguageSubtitle = "Best if you switch languages"

    /// Extracts the lowercase primary language subtag from a BCP 47 tag (`"fr-CA"` -> `"fr"`).
    /// Returns `nil` for absent or blank values (meaning the voice speaks any language).
    public static func primaryLanguageCode(of raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let primary = trimmed.split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? trimmed
        let lowered = primary.lowercased()
        return lowered.isEmpty ? nil : lowered
    }

    /// Display name for a primary language code using `locale`, or "Any language" for `nil`.
    public static func languageName(for code: String?, locale: Locale = .current) -> String {
        guard let code else { return anyLanguageName }
        guard let localized = locale.localizedString(forLanguageCode: code), !localized.isEmpty else {
            return code
        }
        return localized.prefix(1).uppercased(with: locale) + localized.dropFirst()
    }

    /// The initial language to open the picker on: the chosen voice's primary language when it has one,
    /// otherwise "Any language" (`nil`) if any multilingual voices exist, else the first available language.
    public static func initialLanguage(
        in voices: [LiveVoiceVoice],
        selectedVoiceID: String?,
        preferredLanguages: [String] = Locale.preferredLanguages,
        locale: Locale = .current
    ) -> String? {
        if let selectedVoiceID, !selectedVoiceID.isEmpty,
            let chosen = voices.first(where: { $0.id.lowercased() == selectedVoiceID.lowercased() })
        {
            return primaryLanguageCode(of: chosen.language)
        }
        if voices.contains(where: { primaryLanguageCode(of: $0.language) == nil }) {
            return nil
        }
        return languageGroups(in: voices, preferredLanguages: preferredLanguages, locale: locale).first?.code
    }

    /// Groups voices by primary language: "Any language" first, then the device's preferred languages,
    /// then the remaining languages alphabetically by localized name.
    public static func languageGroups(
        in voices: [LiveVoiceVoice],
        preferredLanguages: [String] = Locale.preferredLanguages,
        locale: Locale = .current
    ) -> [LanguageGroup] {
        var anyCount = 0
        var countsByCode: [String: Int] = [:]
        for voice in voices {
            if let code = primaryLanguageCode(of: voice.language) {
                countsByCode[code, default: 0] += 1
            } else {
                anyCount += 1
            }
        }

        var result: [LanguageGroup] = []
        if anyCount > 0 {
            result.append(
                LanguageGroup(
                    code: nil,
                    name: anyLanguageName,
                    subtitle: anyLanguageSubtitle,
                    count: anyCount
                ))
        }

        var preferredCodes: [String] = []
        var seenPreferred: Set<String> = []
        for raw in preferredLanguages {
            guard let code = primaryLanguageCode(of: raw), countsByCode[code] != nil,
                seenPreferred.insert(code).inserted
            else { continue }
            preferredCodes.append(code)
        }

        for code in preferredCodes {
            result.append(
                LanguageGroup(
                    code: code,
                    name: languageName(for: code, locale: locale),
                    count: countsByCode[code] ?? 0
                ))
        }

        let rest = countsByCode.keys
            .filter { !seenPreferred.contains($0) }
            .map { code in
                LanguageGroup(
                    code: code,
                    name: languageName(for: code, locale: locale),
                    count: countsByCode[code] ?? 0
                )
            }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }

        result.append(contentsOf: rest)
        return result
    }

    /// Distinct accent places for the active language, returned only when the language has more than one place.
    /// Always empty for "Any language" (`language == nil`).
    public static func places(in voices: [LiveVoiceVoice], forLanguage language: String?) -> [String] {
        guard let language else { return [] }
        var seen: Set<String> = []
        var found: [String] = []
        for voice in voices where primaryLanguageCode(of: voice.language) == language {
            guard let raw = voice.place?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
                continue
            }
            if seen.insert(raw).inserted {
                found.append(raw)
            }
        }
        guard found.count > 1 else { return [] }
        return found.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }

    /// The genders worth a chip for `language`: some of its voices have it and some don't, so a chip always finds a
    /// voice and always narrows the list.
    public static func genders(in voices: [LiveVoiceVoice], forLanguage language: String?) -> [LiveVoiceVoice.Gender] {
        let spoken = voices.filter { primaryLanguageCode(of: $0.language) == language }
        return [.female, .male].filter { gender in
            spoken.contains { $0.gender == gender } && spoken.contains { $0.gender != gender }
        }
    }

    /// The pitches worth a chip for `language`, as `genders`.
    public static func pitches(in voices: [LiveVoiceVoice], forLanguage language: String?) -> [LiveVoiceVoice.Pitch] {
        let spoken = voices.filter { primaryLanguageCode(of: $0.language) == language }
        return LiveVoiceVoice.Pitch.allCases.filter { pitch in
            spoken.contains { $0.pitch == pitch } && spoken.contains { $0.pitch != pitch }
        }
    }

    /// Filters `voices` by the active `LiveVoiceFilter`.
    public static func filter(_ voices: [LiveVoiceVoice], by filter: LiveVoiceFilter) -> [LiveVoiceVoice] {
        voices.filter { voice in
            guard primaryLanguageCode(of: voice.language) == filter.language else { return false }
            if let gender = filter.gender, voice.gender != gender { return false }
            if let pitch = filter.pitch, voice.pitch != pitch { return false }
            if let place = filter.place {
                let voicePlace = voice.place?.trimmingCharacters(in: .whitespacesAndNewlines)
                if voicePlace != place { return false }
            }
            return true
        }
    }

    /// Count label ("1 voice" / "149 voices").
    public static func countLabel(_ count: Int) -> String {
        count == 1 ? "1 voice" : "\(count) voices"
    }

    /// Empty-state message when filters leave zero voices.
    public static func emptyMessage(forLanguage language: String?, locale: Locale = .current) -> String {
        if let language {
            return "No voice like that in \(languageName(for: language, locale: locale))"
        }
        return "No voice like that"
    }

    /// Subtitle line beneath `voice.name`:
    /// - Voice with a language: "Woman, 53, Montreal" (whichever of gender, age, place are known; falls back to `detail`).
    /// - Voice with no language: "Woman, soft, calm and soothing" (gender/age + `detail`).
    public static func subtitle(for voice: LiveVoiceVoice) -> String? {
        let genderWord: String? =
            switch voice.gender {
            case .female: "Woman"
            case .male: "Man"
            case .neutral: "Neutral"
            case nil: nil
            }
        let ageWord = voice.age.flatMap { $0 > 0 ? String($0) : nil }
        let detailText = voice.detail?.trimmingCharacters(in: .whitespacesAndNewlines)
        let nonEmptyDetail = (detailText?.isEmpty == false) ? detailText : nil

        if primaryLanguageCode(of: voice.language) == nil {
            var parts = [genderWord, ageWord].compactMap(\.self)
            if let nonEmptyDetail {
                if parts.isEmpty {
                    parts.append(nonEmptyDetail)
                } else {
                    let loweredFirst = nonEmptyDetail.prefix(1).lowercased() + nonEmptyDetail.dropFirst()
                    parts.append(loweredFirst)
                }
            }
            return parts.isEmpty ? nil : parts.joined(separator: ", ")
        }

        let placeText = voice.place?.trimmingCharacters(in: .whitespacesAndNewlines)
        let nonEmptyPlace = (placeText?.isEmpty == false) ? placeText : nil
        let parts = [genderWord, ageWord, nonEmptyPlace].compactMap(\.self)
        if !parts.isEmpty {
            return parts.joined(separator: ", ")
        }
        return nonEmptyDetail
    }
}
