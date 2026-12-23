import Foundation
import Glance
import Testing

// A made-up wake that ends at 1.5 s, heard as 1.5 s live pages of fifteen 100 ms frames each.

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

/// His ask to 4.3 s, ended by the quiet heard to 5.5 s.
private func end(_ record: inout HeyLifeTurnRecord) {
    record.ended(speechEnd: at(4.3), decidedAt: at(5.5), by: .quiet)
}

@Test func anEndSaysWhereWhenAndByWhat() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    hear(&record, [allLoud, allLoud, page { $0 < 13 }, allQuiet])
    #expect(record.fields == ["ends": "0", "heard_ms": "4500"], "never ended: it says how long it heard")
    end(&record)
    #expect(
        record.fields == [
            "ends": "1", "by": "quiet", "end_ms": "2800", "decided_ms": "4000", "quiet_ms": "1200", "heard_ms": "4500",
        ])
    var stopped = HeyLifeTurnRecord(after: wakeEnd)
    stopped.ended(speechEnd: at(4.3), decidedAt: at(5.5), by: .pagesStopped)
    #expect(stopped.fields["by"] == "pages_stopped")
}

@Test func heSpeakingAgainWithinFifteenSecondsOfTheEndIsCounted() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    hear(&record, [allLoud, allLoud, page { $0 < 13 }, page { $0 >= 12 }])
    end(&record)
    // Decided at 5.5 s; he spoke again at 5.7 s.
    #expect(record.fields["resumed"] == "1")
    #expect(record.fields["resumed_in_ms"] == "200")
}

@Test func whetherHeResumedIsKnownOnlyOnceHeardFifteenSecondsPastTheEnd() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    hear(&record, [allLoud, allLoud, page { $0 < 13 }, allQuiet])
    end(&record)
    #expect(record.fields["resumed"] == nil)
    #expect(!record.isDone)
    // Heard through 21 s, past 5.5 s + 15 s.
    hear(&record, Array(repeating: allQuiet, count: 11), from: 4.5)
    #expect(record.isDone)
    #expect(record.fields["resumed"] == "0")
}

@Test func onlyTheFirstEndIsTheAsksButEveryEndCounts() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    end(&record)
    record.ended(speechEnd: at(9), decidedAt: at(11), by: .pagesStopped)
    #expect(record.fields["by"] == "quiet")
    #expect(record.fields["end_ms"] == "2800")
    #expect(record.fields["ends"] == "2")
}

@Test func anEndForGoodIsTheOneSaidEvenAfterAQuietHeSpokeOnFrom() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    end(&record)
    record.ended(speechEnd: at(9), decidedAt: at(12), by: .over)
    #expect(record.fields == ["ends": "2", "by": "over", "end_ms": "7500", "decided_ms": "10500"])
}

@Test func theFieldsHoldNumbersAndItsCodeOnly() {
    var record = HeyLifeTurnRecord(after: wakeEnd)
    hear(&record, [allLoud, allLoud, page { $0 < 13 }, page { $0 >= 12 }] + Array(repeating: allQuiet, count: 11))
    end(&record)
    let numeric = CharacterSet(charactersIn: "0123456789.,-")
    for (key, value) in record.fields where key != "by" {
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
    end(&record)
    // Heard through 6.0 s only; no speech after 5.5 s.
    #expect(record.fields["resumed"] == nil)
    #expect(record.fields["heard_ms"] == "4500")
}
