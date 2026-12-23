# Nuke Apify data changes

Removed from the stored shapes: the `ran` line kind of `requests-for-owner.jsonl`, the card need of kind `apify`, the
`runs` option mark, and the `apify` provider and kind in spending days.

Nothing converts: the live data held none of them when checked (19 Dec 2026), and a fresh installation never writes them.
Nor could a packaged Life (checked 23 Dec 2026): Apify needed `APIFY_TOKEN` in the environment, which no setup step ever set.
