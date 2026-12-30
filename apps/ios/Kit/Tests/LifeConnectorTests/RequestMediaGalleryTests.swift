import Foundation
import LifeNavigation
import LifeWire
import Testing

private func makeDraftFile(_ name: String, mime: String? = "image/jpeg", size: Int = 1024) throws
    -> RequestForOwner.Draft.File
{
    let mimeJSON = mime.map { #""\#($0)""# } ?? "null"
    let json = #"{"name":"\#(name)","size":\#(size),"mime":\#(mimeJSON)}"#
    return try JSONDecoder().decode(RequestForOwner.Draft.File.self, from: Data(json.utf8))
}

private func makeLifeLink(_ ref: String, kind: String = "file") throws -> RequestForOwner.LifeLink {
    let json = #"{"ref":"\#(ref)","kind":"\#(kind)"}"#
    return try JSONDecoder().decode(RequestForOwner.LifeLink.self, from: Data(json.utf8))
}

@Test func draftPhotosHandleZeroOneTwoTwelveAndThirteenWithOriginalIndices() throws {
    let card = "dec_000000000001"

    // 0 photos (including non-photo files only)
    let zero = RequestMediaGallery.draftPhotos(
        card: card,
        files: [
            try makeDraftFile("invoice.pdf", mime: "application/pdf"), try makeDraftFile("clip.mp4", mime: "video/mp4"),
        ]
    )
    #expect(zero.isEmpty)
    #expect(zero.presentation == .empty)
    #expect(zero.pagerSelection(tappingVisibleIndex: 0) == nil)

    // 1 photo mixed after a PDF preserves original index 1 and renders as a cover
    let one = RequestMediaGallery.draftPhotos(
        card: card,
        files: [try makeDraftFile("doc.pdf", mime: "application/pdf"), try makeDraftFile("hero.jpg")]
    )
    #expect(one.items.count == 1)
    #expect(one.items[0].source.thumbnailCacheKey == "\(card)/1")
    #expect(one.items[0].source == .draftFile(card: card, index: 1))
    #expect(one.presentation == .cover(one.items[0]))
    let oneSelection = try #require(one.pagerSelection(tappingVisibleIndex: 0))
    #expect(oneSelection.items.count == 1 && oneSelection.initialIndex == 0)

    // 2 photos interleaved with non-photos preserve original indices 1 and 3 and use 3-column grid
    let two = RequestMediaGallery.draftPhotos(
        card: card,
        files: [
            try makeDraftFile("spec.pdf", mime: "application/pdf"),
            try makeDraftFile("first.png", mime: "image/png"),
            try makeDraftFile("clip.mov", mime: "video/quicktime"),
            try makeDraftFile("second.heic", mime: "image/heic"),
        ]
    )
    #expect(two.items.map(\.source) == [.draftFile(card: card, index: 1), .draftFile(card: card, index: 3)])
    guard case .grid(let twoVisible, let twoOverflow) = two.presentation else {
        Issue.record("Expected grid for 2 photos")
        return
    }
    #expect(twoVisible.count == 2 && twoOverflow == 0)
    #expect(RequestMediaGallery.overflowBadge(for: twoOverflow) == nil)

    // 12 photos: full 12 thumbnails, zero overflow
    let twelveFiles = try (0..<12).map { try makeDraftFile("photo-\($0).jpg") }
    let twelve = RequestMediaGallery.draftPhotos(card: card, files: twelveFiles)
    guard case .grid(let twelveVisible, let twelveOverflow) = twelve.presentation else {
        Issue.record("Expected grid for 12 photos")
        return
    }
    #expect(twelveVisible.count == 12 && twelveOverflow == 0)
    #expect(RequestMediaGallery.overflowBadge(for: twelveOverflow) == nil)

    // 13 photos (with a leading PDF at index 0): capped at 12 thumbnails with +1 overflow,
    // and tapping tile 12 opens the pager with all 13 items at index 11 so photo 13 (original index 13) is swipeable.
    let thirteenFiles =
        [try makeDraftFile("cover.pdf", mime: "application/pdf")]
        + (try (0..<13).map { try makeDraftFile("shot-\($0).jpg") })
    let thirteen = RequestMediaGallery.draftPhotos(card: card, files: thirteenFiles)
    #expect(thirteen.items.count == 13)
    guard case .grid(let thirteenVisible, let thirteenOverflow) = thirteen.presentation else {
        Issue.record("Expected grid for 13 photos")
        return
    }
    #expect(thirteenVisible.count == 12 && thirteenOverflow == 1)
    #expect(RequestMediaGallery.overflowBadge(for: thirteenOverflow) == "+1")

    let overflowTap = try #require(thirteen.pagerSelection(tappingVisibleIndex: 11))
    #expect(overflowTap.items.count == 13)
    #expect(overflowTap.initialIndex == 11)
    #expect(overflowTap.items[11].source == .draftFile(card: card, index: 12))
    #expect(overflowTap.items[12].source == .draftFile(card: card, index: 13))

    var pager = AttachmentPager(count: overflowTap.items.count, initialIndex: overflowTap.initialIndex)
    #expect(pager.positionLabel == "12 of 13")
    #expect(pager.canGoNext)
    pager.step(1)
    #expect(pager.index == 12)
    #expect(pager.positionLabel == "13 of 13")
}

@Test func contextPicturesDeduplicateAndIgnoreNonMadePictures() throws {
    let card = "dec_000000000002"
    let id1 = "file_" + String(repeating: "a", count: 64)
    let id2 = "file_" + String(repeating: "b", count: 64)
    let links = [
        try makeLifeLink("person:ana", kind: "person"),
        try makeLifeLink("file:whatsapp:123@g.us/M1", kind: "file"),
        try makeLifeLink("file:\(id1)#800x600", kind: "file"),
        try makeLifeLink("file:\(id1)", kind: "file"),
        try makeLifeLink("file:\(id2)", kind: "file"),
    ]
    let gallery = RequestMediaGallery.contextPictures(card: card, lifeLinks: links)
    #expect(gallery.items.map(\.source) == [.requestFile(card: card, id: id1), .requestFile(card: card, id: id2)])
    // Reopening after the last thread holder is deleted must never hit a shared preview.
    #expect(gallery.items.allSatisfy { $0.source.thumbnailCacheKey == nil })
    guard case .grid(let visible, let overflow) = gallery.presentation else {
        Issue.record("Expected grid for 2 context pictures")
        return
    }
    #expect(visible.count == 2 && overflow == 0)
}

@Test func accessibilityLabelsDistinguishLoadingLoadedFailedAndOverflow() {
    let item = RequestMediaItem(name: "Menu.jpg", source: .draftFile(card: "dec_000000000003", index: 11))
    #expect(
        RequestMediaGallery.tileAccessibilityLabel(
            item: item, index: 0, total: 1, overflowCount: 0, isOverflowTile: false, state: .loading)
            == "Menu.jpg, loading")
    #expect(
        RequestMediaGallery.tileAccessibilityLabel(
            item: item, index: 0, total: 1, overflowCount: 0, isOverflowTile: false, state: .failed)
            == "Couldn’t load Menu.jpg")
    #expect(
        RequestMediaGallery.tileAccessibilityLabel(
            item: item, index: 11, total: 13, overflowCount: 1, isOverflowTile: true, state: .loaded)
            == "Menu.jpg, photo 12 of 13, plus 1 more")
    #expect(
        RequestMediaGallery.tileAccessibilityLabel(
            item: item, index: 11, total: 13, overflowCount: 1, isOverflowTile: true, state: .failed)
            == "Couldn’t load Menu.jpg, photo 12 of 13, plus 1 more")
}

@Test func reviewFilesLeadWithChangedPreserveIndicesSupportPDFsVariantsAndProofGuards() throws {
    let cardID = "dec_000000000009"
    let sha1 = String(repeating: "1", count: 64)
    let sha2 = String(repeating: "2", count: 64)
    let sha3 = String(repeating: "3", count: 64)
    let json = """
        {
          "ref": "\(cardID)",
          "cardVersion": "0123456789abcdef",
          "group": "agent question",
          "title": "Revised flyer and terms",
          "question": "Approve print?",
          "asker": "agent_service",
          "options": [
            {"id": "opt_a", "label": "Terracotta", "requiresProofReview": true},
            {"id": "opt_b", "label": "Deep navy", "takes": "note", "requiresProofReview": true},
            {"id": "drop", "label": "Drop", "icon": "drop", "plainNo": true, "requiresProofReview": false}
          ],
          "reviewFiles": [
            {"index": 0, "id": "file_\(sha1)", "name": "front-v1.png", "mime": "image/png", "size": 100, "sha256": "\(sha1)", "label": "Front unchanged", "changed": false, "available": true},
            {"index": 1, "id": "file_\(sha2)", "name": "back-v2.png", "mime": "image/png", "size": 200, "sha256": "\(sha2)", "label": "Back v2", "changed": true, "optionId": "opt_a", "available": false},
            {"index": 2, "id": "file_\(sha3)", "name": "terms-v2.pdf", "mime": "application/pdf", "size": 300, "sha256": "\(sha3)", "label": "Page 3 revised", "changed": true, "optionId": "opt_b", "available": true}
          ],
          "clips": [],
          "likelyPeople": [],
          "links": []
        }
        """
    let card = try JSONDecoder().decode(RequestForOwner.self, from: Data(json.utf8))
    let all = RequestMediaGallery.reviewFiles(card: card.ref, files: card.reviewFiles)

    // Changed items lead (indices 1 and 2), unchanged follows (index 0), preserving exact server indices.
    #expect(all.items.map(\.name) == ["back-v2.png", "terms-v2.pdf", "front-v1.png"])
    #expect(
        all.items.map(\.source) == [
            .reviewFile(card: cardID, index: 1, sha256: sha2, mime: "image/png"),
            .reviewFile(card: cardID, index: 2, sha256: sha3, mime: "application/pdf"),
            .reviewFile(card: cardID, index: 0, sha256: sha1, mime: "image/png"),
        ])
    // Never uses a shared thumbnail cache key so deleted/tampered bytes recheck live.
    #expect(all.items.allSatisfy { $0.source.thumbnailCacheKey == nil })
    // Photo vs PDF split preserves changed-first order.
    let photos = RequestMediaGallery.reviewPhotos(card: card.ref, files: card.reviewFiles)
    let docs = RequestMediaGallery.reviewDocuments(card: card.ref, files: card.reviewFiles)
    #expect(photos.items.map(\.name) == ["back-v2.png", "front-v1.png"])
    #expect(docs.map(\.name) == ["terms-v2.pdf"])
    // VoiceOver label includes updated + change label.
    #expect(
        RequestMediaGallery.tileAccessibilityLabel(
            item: all.items[0], index: 0, total: 2, overflowCount: 0, isOverflowTile: false, state: .loaded)
            == "back-v2.png, updated, Back v2, photo 1 of 2")

    // Proof guard: opt_a is blocked (its bound file is unavailable), opt_b is allowed (its PDF + card-wide front are intact),
    // and Drop is always allowed!
    #expect(card.unavailableProofReason(forOption: "opt_a") != nil)
    #expect(card.unavailableProofReason(forOption: "opt_b") == nil)
    #expect(card.unavailableProofReason(forOption: "drop") == nil)
    // Live failed load of card-wide front blocks opt_b too, while Drop stays available.
    #expect(card.unavailableProofReason(forOption: "opt_b", failedFileIDs: ["file_\(sha1)"]) != nil)
    #expect(card.unavailableProofReason(forOption: "drop", failedFileIDs: ["file_\(sha1)"]) == nil)
    // Multi-select donePicks helper fails closed if any picked option has unavailable/failed proof.
    #expect(card.unavailableProofReason(forOptions: ["opt_b", "opt_a"]) != nil)
    #expect(card.unavailableProofReason(forOptions: ["opt_b"]) == nil)
    #expect(card.unavailableProofReason(forOptions: ["opt_b"], failedFileIDs: ["file_\(sha1)"]) != nil)
    #expect(card.unavailableProofReason(forOptions: ["drop"], failedFileIDs: ["file_\(sha1)"]) == nil)

    // Missing mark on a card with reviewFiles (older computer) fails closed and counts as needing proof.
    let unmarkedJSON = json.replacingOccurrences(of: #", "requiresProofReview": false"#, with: "")
        .replacingOccurrences(of: #", "requiresProofReview": true"#, with: "")
    let unmarked = try JSONDecoder().decode(RequestForOwner.self, from: Data(unmarkedJSON.utf8))
    #expect(unmarked.requiresProofReview(forOption: "drop"))
    #expect(unmarked.requiresProofReview(forOption: "opt_a"))
    #expect(unmarked.requiresProofReview(forOption: "opt_b"))
}
