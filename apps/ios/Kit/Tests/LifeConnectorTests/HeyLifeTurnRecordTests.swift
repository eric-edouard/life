import Foundation
import Glance
import Testing

// A made-up wake that ends at 1.5 s, heard as 1.5 s live pages of fifteen 100 ms frames each, with made-up answers
// of Smart Turn: nothing here runs the model.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)
private let wakeEnd = t0.addingTimeInterval(1.5)

private func page(_ isLoud: (Int) -> Bool) -> [Double] { (0..<15).map { isLoud($0) ? 0.8 : 0.05 } }
private let allLoud = page { _ in true }
private let allQuiet = page { _ in false }

private func at(_ seconds: TimeInterval) -> Date { t0.addingTimeInterval(seconds) }

/// Pages from `from` s on, 1.5 s apart.
private func hear(_ record: inout HeyLifeTurnRecord, _ pages: [[Double]], from: TimeInterval = 0) {
    for (index, levels) in pages.enumerated() {
        record.heard(start: at(from + Double(index) * 1.5), levels: levels)
    }
}

/// His ask to 4.3 s, Smart Turn asked at 5.3 s (1 s of quiet).
private let ask = HeyLifeSpeechEnd.Ask(at: at(5.3), quiet: 1.0, speechEnd: at(4.3))

@Test func aSmartTurnEndRecordsItsRuleProbabilityQuietAndLatency() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    hear(&record, [allLoud, allLoud, page { $0 < 13 }, allQuiet])
    record.answered(ask, probability: 0.82, latency: 0.012, ended: true)
    let fields = record.fields
    #expect(fields["by_smart_turn"] == "1")
    #expect(fields["end_ms"] == "2800")
    #expect(fields["decided_ms"] == "3800")
    #expect(fields["quiet_ms"] == "1000")
    #expect(fields["p"] == "0.820")
    #expect(fields["latency_ms"] == "12.0")
    #expect(fields["answers"] == "1")
    #expect(fields["complete"] == "0.70")
    #expect(fields["quick_quiet_ms"] == "1000")
}

@Test func aQuietEndRecordsTheTwoSecondRuleAndEveryUnsureAnswer() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    hear(&record, [allLoud, allLoud, page { $0 < 13 }, allQuiet, allQuiet])
    record.answered(ask, probability: 0.3, latency: 0.01, ended: false)
    record.ended(speechEnd: at(4.3), decidedAt: at(6.3), bySmartTurn: false)
    let fields = record.fields
    #expect(fields["by_smart_turn"] == "0")
    #expect(fields["quiet_ms"] == "2000")
    #expect(fields["answers_p"] == "0.300")
    #expect(fields["p"] == nil)
}

@Test func heSpeakingAgainWithinFifteenSecondsOfTheEndIsCounted() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    hear(&record, [allLoud, allLoud, page { $0 < 13 }, page { $0 >= 12 }])
    record.answered(ask, probability: 0.9, latency: 0.01, ended: true)
    // Decided at 5.3 s; he spoke again at 5.7 s.
    #expect(record.fields["resumed"] == "1")
    #expect(record.fields["resumed_in_ms"] == "400")
}

@Test func whetherHeResumedIsKnownOnlyOnceHeardFifteenSecondsPastTheEnd() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    hear(&record, [allLoud, allLoud, page { $0 < 13 }, allQuiet])
    record.answered(ask, probability: 0.9, latency: 0.01, ended: true)
    #expect(record.fields["resumed"] == nil)
    #expect(!record.isDone)
    // Heard through 21 s, past 5.3 s + 15 s.
    hear(&record, Array(repeating: allQuiet, count: 11), from: 4.5)
    #expect(record.isDone)
    #expect(record.fields["resumed"] == "0")
}

@Test func onlyTheFirstEndIsTheAsksButEveryEndCounts() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    record.answered(ask, probability: 0.9, latency: 0.01, ended: true)
    record.ended(speechEnd: at(9), decidedAt: at(11), bySmartTurn: false)
    #expect(record.fields["by_smart_turn"] == "1")
    #expect(record.fields["end_ms"] == "2800")
    #expect(record.fields["ends"] == "2")
}

@Test func aModelThatCannotAnswerIsCounted() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    record.answered(ask, probability: nil, latency: 0.001, ended: false)
    #expect(record.fields["missed"] == "1")
    #expect(record.fields["answers"] == "0")
    #expect(record.fields["answers_p"] == nil)
}

@Test func theFieldsHoldNumbersOnly() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    hear(&record, [allLoud, allLoud, page { $0 < 13 }, page { $0 >= 12 }] + Array(repeating: allQuiet, count: 11))
    record.answered(ask, probability: 0.9, latency: 0.01, ended: true)
    let numeric = CharacterSet(charactersIn: "0123456789.,-")
    for (key, value) in record.fields {
        #expect(value.unicodeScalars.allSatisfy(numeric.contains), "\(key)=\(value)")
    }
}

@Test func seededTailAndOverlappingLivePagesDeduplicateInTurnRecord() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    // Seeded merged chunk covers [0..3.0 s]; duplicate live page [1.5..3.0 s] must not change heardThrough or resumes.
    let merged = allLoud + allLoud
    record.heard(start: t0, levels: merged)
    record.heard(start: at(1.5), levels: allLoud)
    record.heard(start: at(3.0), levels: page { $0 < 13 })
    record.heard(start: at(4.5), levels: allQuiet)
    record.answered(ask, probability: 0.9, latency: 0.01, ended: true)
    // Heard through 6.0 s only; no speech after 5.3 s.
    #expect(record.fields["resumed"] == nil)
    #expect(record.fields["heard_ms"] == "4500")
}
