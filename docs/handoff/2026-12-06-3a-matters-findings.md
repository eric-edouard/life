# Why "Done, or still on?" doesn't empty itself: findings for the matters rebuild (6 Dec 2026)

From the matters thread (branch `t3/matter-sweep`), for the rebuild in issue #2443. The work stopped when the rebuild
replaced observer v10, the sweep and the folds. What is already settled:

- **#2449, merged:** mail sources are re-read as mail (case `mail-source-read-as-voice-turn`).
- **Live cleanup, on his yes:** 15 high-confidence cards were closed through his own answer path
  (`answerWithResult`, Done or Drop). A second, stronger pass over the rest is under way; its results go to the main thread.

## Root causes

1. **The write guard refused done-proof from the same instant as the raising line.**
   - `isNewerThanRaised` (`matter-state.ts`) only accepted a closing source dated *after* the line that raised the
     matter.
   - A day's voice turns can share one timestamp. So "I gave him the €20" (the cash case, `matter_0cd490c3017c`) said
     in the same recording as the promise was refused (`no_newer_evidence`), and the step stayed open.
   - The fix on the branch (`isBeyondRaised`) accepts any line but the raising one, same instant included; the raising
     line alone is still refused (`only_raising_line`).
   - Cases: `done-on-a-line-of-its-day`; eval fixtures `cash-paid-same-day-closes` (a similar €20 owed to someone
     else stays open) and `cash-promise-stays-open` (a promise stays open).

2. **Coverage: many cards were never looked at again.**
   - The look picker (`look-at --moves`, `matterGateOf`) skipped quiet matters, yet "Done, or still on?" lists them.
   - `recheckOf` let an open step he owes drift to a 90-day look, where it was effectively never seen (case
     `quiet-step-never-looked-at`, capped at 14 days on the branch).
   - The nightly cap (`ceil(due/7)`, recomputed each night) never drained a burst: of 206 due at once, 181 were
     looked at within 7 nights (case `sweep-cap-drains-queue`). On today's store a 14-night replay showed the same
     82 due and 25 a night with either cap, so the fix adds no calls in normal running.
   - A look that threw took the first slot again every night: no backoff.
   - No log line per look, so none of this was visible.
   - To-do entries (`entry_`) with no matter are never seeded or looked at, so nothing ever closes them.
   - A step held only by the view (`resolveSteps` pulls it in from records), not by the stored matter, closes only
     when its whole matter does (about 35 of 166 cards).

3. **Evidence the observer cited could not be read again, so closes were refused (`unverified_sources`).**
   - Mail: every `msg:gmail|…` and `msg:mail|…` ref holds "@" and ":", so it went to the voice reader and was never
     found. **Fixed in #2449.**
   - Observations: the index holds only active or retired ones (`shownOf`). One that was re-extracted
     (`replaced`) or whose unit is gone is not there. In about 1 of 5 matter sources, `findIndexedObservation`
     finds nothing, live too, so a close must rest on another raw line.
   - 167 sources are chat-level refs (`whatsapp:<chat>`, no message), which can never verify.
   - Voice re-reads need the voice token: a copy needs `VOICE_TOKEN` (a copy is not "his own Life").
   - The prompt (v9) also had no rule for "not his need" (a request to Life or an agent, someone else's notice, an
     outcome-only line), for twins seen at a look, or for a moment that passed on its own date. v10 on the branch
     adds them; eval fixtures: `moment-passed-dismissed`, `request-to-life-dismissed`, `twin-step-merged`.

**Not a cause worth building for (Astra audit item 3, asks vs steps):** only 1 of 52 open asks ends exactly an owed
step. An answer closes a matter only through an `ends` option he picks.

**Noise:** a single look is not deterministic. Re-running 9 matters gave 4 closes or ended steps that the first run
didn't.

## The reference set (166 cards, sorted by Sonnet from raw evidence)

- 51 closable: 9 done, 9 outdated, 23 useless, 10 duplicate. The other 115 are still on.
- Each card is `matter/step` with its confidence, `h` (high) or `l` (low). Step ids that are plain text or a source
  ref are shown by their kind.
- The full set (why, evidence quotes, twins) is in his data repo: `docs/audits/2026-12-06-matters-reference-set.json`.
- The 15 high-confidence closable cards are already closed live.

**done** (9): matter_1a9124abfd71/obs_ade672f9f205(l), matter_e6084454880f/obs_84a160ff289c(h), matter_102b856b0088/obs_dd6b929f7d96(h), matter_e2388de3ffc9/obs_e3df5ad33cec(h), matter_0f463174931c/obs_2e8a7e247eeb(l), matter_534c668bbd5f/obs_5184dc7337cb(l), matter_71abbdb3f95d/obs_6fffb243e893(l), matter_46ea17b61e14/obs_fee056448e3a(l), matter_a6b5c4ed93c7/obs_3595c4b55e81(h)

**outdated** (9): matter_f9f544d67626/obs_fe63280fcedb(l), matter_799fb6c5cfc4/obs_d5805af12db2(l), matter_89b6f5583e71/obs_eb280f423fd8(l), matter_3c3a081d61bb/obs_68b0aff86d16(h), matter_2320a6fd86ae/obs_dc5b56c29eb1(l), matter_5b98aef9063b/obs_a2c0c8e8d712(l), matter_5460ea173e00/(a msg step)(l), matter_9d645cc1d073/obs_12bf460fd07b(l), matter_ad8b357927ff/obs_265f7abc2733(l)

**useless** (23): matter_7f9864e90226/obs_bb3b124571c1(l), matter_b36961054eb4/obs_01ff96f7064a(l), matter_a87355b6eabc/obs_703ee6fe245f(l), matter_9fc32fb20abe/obs_839d96dba5df(l), matter_27f8d48436dc/obs_c5d4345af366(h), matter_b32af5eaf54a/obs_817d73441f79(l), matter_9649d94d8a27/(a msg step)(l), matter_be8f54045d29/obs_0f003bb65f6e(l), matter_f9c074652204/(a msg step)(l), matter_f74ab3bf338e/obs_d171df7d82e0(l), matter_15c10500fba1/obs_036d96c03675(l), matter_313ce5ce5b1b/(a msg step)(l), matter_aeb0ca9a5e9d/obs_e5432d4bf126(h), matter_da8074e1e6fa/(a msg step)(l), matter_a5c6ae37159e/obs_c5e8d0c893bc(h), matter_22fca2f02a49/obs_e0daf183e7a9(l), matter_237042815c31/obs_a0f740cdc3ca(h), matter_f5fe29c81bfb/obs_31199bd031e9(l), matter_228b0edc9ac9/obs_fbd1f9a2eca6(l), matter_421618138add/obs_8672c5e6328a(l), matter_d952f7fac0a3/obs_4520e7d67c4f(h), matter_68a34f17d542/obs_e2c96d777039(h), matter_bfd0cfd4eb73/obs_e711e106e319(l)

**duplicate** (10): matter_9e9e5486e155/entry_ca310097b75b(l), matter_e7253658521c/(a whatsapp step)(h), entry_6d3b79c4ec17/entry_6d3b79c4ec17(h), matter_835ad068e34e/obs_c85c1bb2e340(h), matter_570838e25dd5/obs_c9436cbcd160(h), matter_3bcc1bce1c25/entry_f03805112092(l), matter_849398369366/(a msg step)(l), matter_6723782570ef/obs_bc5f3ad4a348(l), matter_d480c927a664/entry_3cfbbcff0379(l), matter_178ff7407a6a/obs_5a50906f0283(l)

**still_on** (115): entry_9405ddb310e1/entry_9405ddb310e1(h), matter_ab1894e74115/obs_faf071a17a70(l), entry_57b35554cae2/entry_57b35554cae2(l), matter_afa5a919c630/obs_de841472ec80(l), matter_7719376ba155/obs_72c05fdd22fe(h), matter_4ef8ae51a836/obs_9141fbae1157(l), matter_e3681a0f6e7a/obs_38bce373affe(l), matter_1bf1d295dec5/obs_70436265461b(h), matter_8272f0a14811/entry_73f4b3353bdc(h), entry_8d6623ee0e91/entry_8d6623ee0e91(l), matter_952e4ca739a5/(a text step)(l), matter_bdc8177af5f3/obs_675f4fe7a4b1(l), matter_fc8d564cd8db/obs_dc8808de8be4(l), matter_92fa62c9bdc5/obs_0236707dd5a2(l), matter_2ea257ff9a00/obs_fcbca44809e4(l), matter_fc82e45b83fb/(a msg step)(l), matter_0ed04bed8744/(a msg step)(l), matter_a1119f0eed06/entry_7fb7568e40ff(l), matter_3f48375847df/obs_bc194e7c1d4e(l), matter_b35e19fe06f9/obs_cf560df12dad(l), matter_6ee1918db3f3/obs_08962c6694b8(l), matter_ffd910d8c99b/obs_7f8085f5b924(l), matter_ae5c35bdc710/obs_b1253cd0d26e(l), entry_ab0597787150/entry_ab0597787150(l), entry_638985734ce6/entry_638985734ce6(l), matter_26b16bf43343/(a text step)(l), matter_8e360ccb7443/(a msg step)(l), matter_5dc1a04b4317/obs_12db5eec5496(l), matter_5e5d27a8ce56/obs_27a76538f3c6(l), matter_0e4571ea2171/entry_e82bf3b53b92(l), matter_258d17b16092/obs_b384f87db15d(l), matter_081e6e2cb20d/obs_b1023287c0fd(l), matter_29906df48c38/entry_0b4d3530d0ce(h), entry_a9223d6e91b4/entry_a9223d6e91b4(h), matter_b12f6196dd81/obs_ba52f45bcec8(h), entry_79cb3b7b7cfa/entry_79cb3b7b7cfa(l), matter_0d644c6466bd/obs_8ad29ce40884(l), matter_179b7fe84ec4/obs_7e9e87c3ee94(l), matter_5778fc189f07/entry_cd6041b9ac72(h), matter_8b38ce05727e/entry_a7a83522662f(h), matter_4e4650c4583a/obs_bda8f13a0d4d(h), matter_e903197bb022/obs_146e0232f9b8(l), matter_6f5674811b2e/obs_49c9b7b0f965(l), matter_f79c23e3c3a0/entry_ac06eb0d1bf4(l), matter_1ee8f2b77922/obs_93020336a76a(l), entry_25da607aeb89/entry_25da607aeb89(l), entry_27c981cd911b/entry_27c981cd911b(l), matter_31300f0c5b91/obs_b2d9dcdd4e14(l), matter_17c9cec6cfa8/obs_fedeebe8e9b8(l), matter_f6eacaeca0d0/entry_121f3eb9f4c6(l), matter_cd67056540fd/obs_5f2e5be03875(l), matter_74eb4cda319b/obs_b00b327a56ed(l), matter_52e20d383722/obs_29f996cc4e88(h), matter_cb3f44ca97bd/obs_7a4f607fcdb3(h), matter_2f7c33c63716/entry_c0f7e1ea3434(l), matter_419248415ed2/obs_c71246a48df2(l), matter_dd081d804032/obs_336b4013fb0e(l), entry_3daf3ef810ea/entry_3daf3ef810ea(l), matter_2574a1b43b52/entry_c5e50cd1281d(l), entry_89bee4371fe7/entry_89bee4371fe7(l), matter_9d4463847de0/(a text step)(h), matter_724b391e6a09/obs_427e14e8e75a(l), matter_2c67b3e54166/obs_efb237a28d7b(l), matter_8e39f9833d99/entry_6efeb1a9bfe3(l), matter_5a72c80610f0/obs_d679612b844f(l), matter_a814de6d05c0/obs_6b4df6cbe826(l), matter_5fcef688c2f0/obs_f50904eaa626(l), matter_8a1c9f04bd80/obs_4b532405ca16(l), matter_e5b91f0357f1/obs_9ce60c2ca303(h), matter_b63ca1e73eba/entry_caafc4130db9(l), matter_590546ca613d/obs_018962c4ad8a(l), matter_9f95b17c4aad/obs_6f0ae2a12fe3(l), entry_62e762e363f5/entry_62e762e363f5(l), matter_210ed1c073eb/entry_116aefe7f71f(l), matter_822bef2e92ad/obs_481dc811e6bd(l), matter_16fd894ebbc5/(a msg step)(h), matter_fda34e862a8e/obs_8f7ac0306b7f(l), matter_b4c8712a7bea/entry_df42deff53cd(l), matter_594eb17c5fc8/obs_0968a38a930e(l), matter_b6094b4827d6/obs_6264d0b98bb3(l), matter_50d2fd7b8fa1/obs_103bc9b4d9de(l), matter_06dc200e43b2/entry_9b6ba6011e72(l), matter_f7b799c5206b/entry_33a3c4fcdddb(h), matter_6379216b42b5/entry_30280b467928(l), matter_bfc5642ed5bd/obs_0cb99b5304d8(l), matter_fdc665cc122e/obs_122692ab142b(h), entry_ab72a24a2b41/entry_ab72a24a2b41(h), matter_2c04d71fdc89/obs_3212becb1f24(l), matter_824812e52b49/(a text step)(l), matter_80130864765e/(a msg step)(h), matter_d6e2d5224a58/obs_41224471d0b4(l), matter_f47dfded1bc1/obs_3d9536285d72(l), matter_6f65406f2a33/obs_e470e5d969cf(l), matter_e4fb4e7e335b/obs_93fa28e13273(l), matter_6723558f6326/entry_0b05abfc7d75(l), matter_f42dde6e0784/obs_4daf32193ac0(l), entry_8964c51ff3d0/entry_8964c51ff3d0(l), matter_859bc8bbe19a/obs_8c1a5c9cefa7(l), matter_5374a7c29510/entry_e065e05a73bc(l), matter_d6eeaafa4ac6/obs_c7eda3fda09b(l), matter_99688b6779f8/(a msg step)(l), matter_4ec548e7a772/obs_98492024f358(l), matter_9900a98b6f83/entry_68a2661fd547(l), matter_c6850f57f7b2/(a msg step)(l), matter_0e87e8ed2bc3/(a msg step)(h), matter_30ae71534569/obs_c0655e8c8fd4(l), matter_e36043da57cc/obs_3c416a0dc92a(l), entry_4f02432adae9/entry_4f02432adae9(l), matter_9f3c2a7b1d4e/(a text step)(l), matter_90fc606cd090/obs_33b33aed0433(l), matter_1d44dbd55dcc/(a msg step)(h), matter_211eaa36ce06/obs_48999908ff7f(h), matter_aa374ba5537d/obs_d721852c1041(l), matter_f10ce85836e6/obs_c253395ec29d(l), matter_36a2eae0a6d2/obs_e670543fa292(l)

## Half-built, on branch `t3/matter-sweep` (not merged, superseded by #2443)

- `65df2490b`:
  - observer v10 (`prompts/memory-matter-observer.v10.md`);
  - the `isBeyondRaised` guard;
  - the 14-day recheck for owed steps;
  - the eval running sweep looks (`looksOf`), plus five fixtures in `scripts/matter-fixtures/`.
- `d6c2ed149`, the sweep:
  - an `isOwedTonight` cap that drains any queue within `SWEEP_NIGHTS`;
  - a 1-day backoff after a look throws;
  - a `matter.look` log line per look.
- `e1c363f41`: `look-at --moves` includes quiet matters.
- Tests fail on the old code and pass on the new, and the eval passes 12 of 12 fixtures. Never pushed for review.

To reuse on the rebuild: the regression cases above, the fixtures, the 206-burst replay test and the reference set as
an eval of the new model's closes.
