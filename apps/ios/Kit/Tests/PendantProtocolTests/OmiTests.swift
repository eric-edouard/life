import Foundation
import Testing

@testable import PendantProtocol

// Byte layouts from BasedHardware/omi `storage.c` and `ring_protocol.dart` (firmware 3.0.21 and 3.0.24).

@Suite struct Omi {
    /// The ring's bytes both phones read alike (`fixtures/wire/omi-ring.json`, shared with the Android app).
    @Test func commandsAndNotificationsMatchTheSharedFixture() throws {
        struct Wire: Decodable {
            struct Entry: Decodable {
                let name: String
                let hex: String
                var seq: UInt64?, unixMillis: UInt64?, status: UInt8?, read: UInt64?, write: UInt64?
                var capacity: UInt32?, dropped: UInt64?, bytes: String?, next: UInt64?, start: UInt64?
                var count: UInt32?, error: String?, caps: UInt8?, version: UInt8?, ringId: UInt64?
            }
            let commands: [Entry]
            let notifications: [Entry]
        }
        let wire = try JSONDecoder().decode(Wire.self, from: Data(contentsOf: Self.fixture))
        for c in wire.commands {
            let expected = Data(hex: c.hex)
            if c.name == "clock" {
                #expect(OmiCommand.clock(unixMillis: try #require(c.unixMillis)) == expected)
                continue
            }
            let command: OmiCommand =
                switch c.name {
                case "info": .info
                case "read": .read(from: try #require(c.seq))
                case "advance": .advance(to: try #require(c.seq))
                case "advanceId": .advanceID(ringID: try #require(c.ringId), to: try #require(c.seq))
                default: throw ProtocolError.unknownCommand
                }
            #expect(command.bytes == expected, "\(c.name)")
            #expect(try OmiCommand(decoding: expected) == command, "\(c.name)")
        }
        for n in wire.notifications {
            let bytes = Data(hex: n.hex)
            switch n.error {
            case "truncated": #expect(throws: ProtocolError.truncated) { try OmiNotification(decoding: bytes) }
            case "unknown": #expect(throws: ProtocolError.unknownCommand) { try OmiNotification(decoding: bytes) }
            default:
                let expected: OmiNotification =
                    switch n.name {
                    case "ack": .ack(status: try #require(n.status))
                    case "info":
                        .info(
                            OmiRingInfo(
                                read: try #require(n.read), write: try #require(n.write),
                                capacity: try #require(n.capacity), dropped: try #require(n.dropped),
                                custody: try n.ringId.map {
                                    OmiCustody(caps: try #require(n.caps), version: try #require(n.version), ringID: $0)
                                }))
                    case "data": .data(Data(hex: try #require(n.bytes)))
                    case "done": .done(status: try #require(n.status), next: try #require(n.next))
                    case "readBegin": .readBegin(start: try #require(n.start), count: try #require(n.count))
                    default: throw ProtocolError.unknownCommand
                    }
                #expect(try OmiNotification(decoding: bytes) == expected, "\(n.name)")
                #expect(expected.encoded == bytes, "\(n.name)")
            }
        }
    }

    /// What only the iPhone's simulated Omi needs: STOP, and CLEAR refused.
    @Test func stopRoundTripsAndClearIsRefused() throws {
        #expect(OmiCommand.stop.bytes == Data([0x03]))
        #expect(try OmiCommand(decoding: Data([0x03])) == .stop)
        #expect(throws: ProtocolError.unknownCommand) { try OmiCommand(decoding: Data([0x13])) }
    }

    static let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "fixtures/wire/omi-ring.json")

    @Test func recordsUnpackTheirFrames() throws {
        let frames = [Data(repeating: 0xB8, count: 80), Data(repeating: 0x5A, count: 79)]
        let record = try OmiRecord(decoding: OmiRecord.encode(timestampSeconds: 1_700_000_123, frames: frames))
        #expect(record.timestampSeconds == 1_700_000_123)
        #expect(record.frames == frames)
    }

    @Test func aLengthWithoutItsFrameEndsTheRecord() throws {
        // The firmware's overflow: a length byte at the end, its frame in the next record, stale bytes after it.
        let frame = Data(repeating: 1, count: 200)
        var bytes = [UInt8](OmiRecord.encode(timestampSeconds: 1_700_000_000, frames: [frame, frame]))
        bytes[4 + 402] = 60
        bytes[4 + 403] = 0xEE
        let record = try OmiRecord(decoding: Data(bytes))
        #expect(record.frames == [frame, frame])
    }

    @Test func aFrameEndingOnTheLastByteIsTheFirmwaresStaleOverflow() throws {
        // `write_to_storage` (transport.c) never ends a frame on the record's last byte: a frame that fits exactly
        // ends one byte before it, and one that would reach it goes to the next record, its length left here over
        // stale bytes. So the longest real frame ends on byte 442, and a length reaching byte 443 is the overflow.
        let first = Data(repeating: 1, count: 200)
        let last = Data(repeating: 2, count: 237)
        let fits = try OmiRecord(decoding: OmiRecord.encode(timestampSeconds: 1_700_000_000, frames: [first, last]))
        #expect(fits.frames == [first, last], "the second frame ends on byte 442")
        var bytes = [UInt8](OmiRecord.encode(timestampSeconds: 1_700_000_000, frames: [first]))
        bytes[4 + 201] = 238
        let overflow = try OmiRecord(decoding: Data(bytes))
        #expect(overflow.frames == [first], "a length reaching byte 443 is the overflow's, over stale bytes")
    }

    @Test func anUptimeStampHasNoTime() throws {
        let record = try OmiRecord(decoding: OmiRecord.encode(timestampSeconds: 0x8000_0010, frames: []))
        #expect(record.timestampSeconds == nil)
        #expect(throws: ProtocolError.truncated) { try OmiRecord(decoding: Data(count: 443)) }
    }

    @Test func recordsAreRebuiltFromAnySplit() {
        let records = (0..<3).map {
            OmiRecord.encode(
                timestampSeconds: 1_700_000_000 + UInt32($0), frames: [Data(repeating: UInt8($0), count: 9)])
        }
        let stream = records.reduce(Data(), +)
        var rebuilt = OmiRecordStream()
        #expect(rebuilt.append(stream.prefix(10)).isEmpty, "bytes before a read began are dropped")
        rebuilt.begin(at: 50)
        var out: [(seq: UInt64, record: Data)] = []
        for start in stride(from: 0, to: stream.count, by: 177) {
            out += rebuilt.append(Data(stream[start..<min(start + 177, stream.count)]))
        }
        #expect(out.map(\.seq) == [50, 51, 52])
        #expect(out.map(\.record) == records)
    }

    @Test func firmwareFreesOnDeliveryFrom3_0_21To3_0_23() {
        #expect(!OmiFirmware.freesOnDelivery("3.0.20"), "3.0.20 frees only on ADVANCE")
        #expect(OmiFirmware.freesOnDelivery("3.0.21"))
        #expect(OmiFirmware.freesOnDelivery("3.0.23.9"))
        #expect(!OmiFirmware.freesOnDelivery("3.0.24"))
        #expect(!OmiFirmware.freesOnDelivery("3.1"))
        #expect(OmiFirmware.freesOnDelivery(nil))
        #expect(OmiFirmware.version("v3.0.21-beta") == [3, 0, 21])
        #expect(OmiFirmware.version("Unknown") == nil)
        #expect(!OmiFirmware.precedes([3, 1], [3, 1, 0]), "3.1 is 3.1.0")
    }

    @Test func firmwareBefore3_0_20OrUnknownIsTooOld() {
        #expect(OmiFirmware.isTooOld("3.0.19"))
        #expect(OmiFirmware.isTooOld("2.9"))
        #expect(OmiFirmware.isTooOld(nil))
        #expect(OmiFirmware.isTooOld("Unknown"))
        #expect(!OmiFirmware.isTooOld("3.0.20"))
        #expect(!OmiFirmware.isTooOld("3.0.21"))
        #expect(!OmiFirmware.isTooOld("v3.0.26-beta"))
    }

    @Test func aRingIDCountsOnlyWithItsCap() {
        let info = OmiRingInfo(read: 0, write: 1, capacity: 9, custody: OmiCustody(caps: 0x07, version: 1, ringID: 5))
        #expect(info.ringID == nil)
        #expect(OmiRingInfo(read: 0, write: 1, capacity: 9).ringID == nil, "3.0.21's INFO has none")
        #expect(DeviceInfo(omiRingID: 5).flashLifeEvidence == "ring_id 5")
    }

    @Test func aSourceIdNamesItsKind() {
        #expect(DeviceKind(deviceID: DeviceKind.omi.deviceID) == .omi)
        #expect(DeviceKind(deviceID: "limitless-pendant") == .limitless)
        let peripheral = UUID()
        let omiPerDevice = DeviceKind.omi.deviceID(for: peripheral)
        let limitlessPerDevice = DeviceKind.limitless.deviceID(for: peripheral)
        #expect(omiPerDevice == "omi-pendant-\(peripheral.uuidString.lowercased())")
        #expect(limitlessPerDevice == "limitless-pendant-\(peripheral.uuidString.lowercased())")
        #expect(DeviceKind(deviceID: omiPerDevice) == .omi)
        #expect(DeviceKind(deviceID: limitlessPerDevice) == .limitless)
        #expect(DeviceKind.omi.deviceID(for: nil) == DeviceKind.omi.deviceID)
        // Matched whole: a likeness never makes an id a kind this build reads.
        for unknown in [
            "omi", "omi-future", "omi-pendant-2", "Omi-pendant", "limitless", "pendant-1", "",
            "omi-pendant-\(peripheral.uuidString.uppercased())",
        ] {
            #expect(DeviceKind(deviceID: unknown) == nil, "\(unknown)")
        }
    }

    @Test func chargingStatusDecodesOnlyZeroAndOne() {
        #expect(OmiGATT.parseChargingStatus(Data([0])) == false)
        #expect(OmiGATT.parseChargingStatus(Data([1])) == true)
        #expect(OmiGATT.parseChargingStatus(Data([0xFF, 1])[1..<2]) == true)
        #expect(OmiGATT.parseChargingStatus(Data()) == nil)
        #expect(OmiGATT.parseChargingStatus(Data([2])) == nil)
        #expect(OmiGATT.parseChargingStatus(Data([0xFF])) == nil)
        #expect(OmiGATT.parseChargingStatus(Data([1, 0])) == nil)
    }

    @Test func custodyEnableAndLiveMarkRoundTrip() throws {
        let cmd = OmiCommand.custodyEnable()
        #expect(cmd.bytes == Data([0x14, 0x01, 0x0F]))
        #expect(try OmiCommand(decoding: cmd.bytes) == cmd)

        let threeByteAck = try OmiNotification(decoding: Data([0x01, 0x00, 0x0F]))
        #expect(threeByteAck == .ack(status: 0, grantedCaps: 0x0F))
        #expect(threeByteAck.encoded == Data([0x01, 0x00, 0x0F]))

        let twoByteAck = try OmiNotification(decoding: Data([0x01, 0x00]))
        #expect(twoByteAck == .ack(status: 0, grantedCaps: nil))
        #expect(twoByteAck.encoded == Data([0x01, 0x00]))

        let mark = OmiNotification.liveMark(ringID: 0x0102_0304_0506_0708, ringSeq: 42, liveIndex: 513)
        #expect(mark.encoded.count == 19)
        #expect(try OmiNotification(decoding: mark.encoded) == mark)
        #expect(throws: ProtocolError.truncated) { try OmiNotification(decoding: Data([0x06, 0x01, 0x02])) }
    }

    @Test func supportsCustodyRequires3_0_24OrNewer() {
        #expect(!OmiFirmware.supportsCustody(nil))
        #expect(!OmiFirmware.supportsCustody("3.0.19"))
        #expect(!OmiFirmware.supportsCustody("3.0.20"))
        #expect(!OmiFirmware.supportsCustody("3.0.21"))
        #expect(!OmiFirmware.supportsCustody("3.0.23"))
        #expect(OmiFirmware.supportsCustody("3.0.24"))
        #expect(OmiFirmware.supportsCustody("3.0.26"))
        #expect(OmiFirmware.supportsCustody("v3.1.0"))
    }

    @Test func liveAudioReassemblerHandlesFragmentsWrapAndDrops() {
        var reassembler = OmiLiveAudioReassembler()
        // Single-fragment frames across 0xFFFF -> 0x0000 wrap.
        let r1 = reassembler.accept(Data([0xFF, 0xFF, 0x00, 0xB8, 0x01]))
        #expect(r1.frames.isEmpty && !r1.droppedGap)
        let r2 = reassembler.accept(Data([0x00, 0x00, 0x00, 0xB8, 0x02]))
        #expect(r2.frames == [Data([0xB8, 0x01])] && !r2.droppedGap)
        // Multi-fragment frame (frag 0 + frag 1).
        let r3 = reassembler.accept(Data([0x01, 0x00, 0x01, 0x03]))
        #expect(r3.frames.isEmpty && !r3.droppedGap)
        let r4 = reassembler.accept(Data([0x02, 0x00, 0x00, 0xB8, 0x04]))
        #expect(r4.frames == [Data([0xB8, 0x02, 0x03])] && !r4.droppedGap)
        // Packet drop (0x03 missing, 0x04 arrives) discards partial and reports gap.
        let r5 = reassembler.accept(Data([0x04, 0x00, 0x00, 0xB8, 0x05]))
        #expect(r5.frames.isEmpty && r5.droppedGap)
        #expect(reassembler.flush() == Data([0xB8, 0x05]))
        #expect(reassembler.flush() == nil)
    }

    @Test func buttonDecodesExactEightByteSingleTapOnly() {
        #expect(OmiButtonEvent.isSingleTap(Data([1, 0, 0, 0, 0, 0, 0, 0])))
        #expect(!OmiButtonEvent.isSingleTap(Data([2, 0, 0, 0, 0, 0, 0, 0])))
        #expect(!OmiButtonEvent.isSingleTap(Data([4, 0, 0, 0, 0, 0, 0, 0])))
        #expect(!OmiButtonEvent.isSingleTap(Data([1, 0])))
        #expect(!OmiButtonEvent.isSingleTap(Data([1, 0, 0, 0, 0, 0, 0, 0, 0])))
    }

    @Test func recordPackSplitsLosslesslyByByteBudgetAndRejectsMalformedFrames() throws {
        let f1 = Data(repeating: 0xB8, count: 200)
        let f2 = Data(repeating: 0x5A, count: 200)
        let f3 = Data(repeating: 0x3C, count: 150)
        let empty = Data()
        let oversized = Data(repeating: 0xFF, count: 256)

        let packed = OmiRecord.pack(timestampSeconds: 1_700_000_500, frames: [f1, empty, f2, oversized, f3])
        #expect(packed.rejected == 2)
        #expect(packed.records.count == 2)
        let decoded = try packed.records.flatMap { try OmiRecord(decoding: $0).frames }
        #expect(decoded == [f1, f2, f3])
        let page = try DeviceKind.omi.decodePage(packed.records[0])
        #expect(page.timestampMillis == 1_700_000_500_000)
        #expect(page.packets.map(\.data) == [f1, f2])
    }
}
