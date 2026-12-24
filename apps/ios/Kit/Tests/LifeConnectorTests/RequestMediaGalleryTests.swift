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
