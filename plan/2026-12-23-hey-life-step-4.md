# Hey Life step 4: start before the quiet is over? [PROPOSED: DO NOT BUILD]

Created: 2026-12-23. Step 4 of `2026-12-22-hey-life-tandem.md` (branch `docs/hey-life-tandem`): `ready` starts the main
session early, later lines steer it, outgoing acts are held until the request closes. Counts and times only.

**Recommendation: do not build it.** "Ready" would arrive at about the moment the quiet ends anyway. The most any early
start could win is about 1.7 s, and it would act on half a request too often. Sending more requests hands-free is worth about 19 s each.

## What it would save

One hands-free request, from his last word. Medians, added up from parts measured apart: **no real wake has used the new
rule yet**, so this is an estimate.

| Part | Seconds | From |
| --- | --- | --- |
| The quiet | 1.2 | the rule |
| The Pendant's pages reaching the phone | about 0.45 | 48 logged cuts: 2.05 s median, less the old 1.6 s rule |
| Voice check | 1.4 | 17 logged checks; 12 took 2.1 s or less, 4 took 12 to 40 s under heavy load |
| Ask to first output | about 4.9 | step 3's trace without its freezes, cold; 3.5 if warm |
| **His last word to first output** | **about 8** | |

**When would "ready" come?** The same pages must arrive (0.45), be turned into words (at least 0.2) and be read by the
model (0.9 median, 1.1 p90, 138 calls). That is **about 1.55 s at best, against 1.65 s for the quiet**. If two answers in a row must
agree, as for a close, it comes later than the quiet.

So it wins only when a request is clear before its last words. How often that happens has not been measured. Those are also the
requests where he is still adding something.

## What it would risk

- **Half a request.** At pauses inside a request, the model on his words said "finished" on 14 of 32 (Smart Turn on 17 of
  32). A `ready` prompt was never tested, but this is the closest evidence.
- **Work that code would have to hold back:** every message, task, calendar event, setting and handover, each with its
  own release at the close. Today only a closed request's message waits.
- **A wrong start costs more than it wins:** a turn on the wrong idea, then a steer or a stop, in the one conversation.

## What is worth more

| Change | Could save | Per |
| --- | --- | --- |
| A request goes hands-free, not through the recording | about 19 s (22 s median to the ask, against about 3) | request that switches |
| A warm session (#4759, still open) | about 1.4 s | ask within 2 min of the last turn, on Claude |
| Start the voice check at 0.6 s of quiet, send only if the quiet reaches 1.2 s | up to 0.6 s | hands-free request |
| `ready` | about 0.1 s, more if he adds to a request that was already clear | hands-free request |

Hands-free is the one to push. In the logs kept today it was sent 1 time in 46 tries (follow-ups included), all before
#4722, #4723 and #4729. Whether those fixed it is what the numbers below will show.

The early voice check acts on nothing and loses no words, but it would hear less of the second after his last word,
which is kept for soft endings. Not now: look again if hands-free works and the check is still over 0.6 s.

**Reopen step 4 only if all three hold** on at least 40 real requests: most go hands-free; the wait before the ask is still what he
notices; and a tested `ready` is wrong at no more than 1 in 40 pauses. Then two rules stand whatever the design. Nothing
outward (a send, a task, an event, a setting, work handed on) happens before the request has ended. Everything he says
until then reaches the same request, or it is asked again whole.

## How to judge step 2 on his next real wakes

Read it after 30 wakes on the new build, or a week, whichever comes first. Phone events are kept 14 days, so not later. Start at
the first wake of the new build (its record no longer has Smart Turn's `complete`):

```sh
sqlite3 "file:$HOME/Library/Application Support/Life/voice/archive.sqlite?mode=ro" \
  "select strftime('%Y-%m-%dT%H:%M:%SZ', min(at) / 1000, 'unixepoch') from events
   where name = 'hey_life.turn_end' and json_extract(fields, '$.complete') is null"
```

Nothing printed means no such wake yet (true on 23 Dec, 02:00). Then save the script below as `judge.py` and run
`python3 judge.py 2026-12-23T08:00:00Z` with that time. It opens every store read-only and prints counts and seconds only.

| Printed | Question | Good | Before |
| --- | --- | --- | --- |
| 1 | Cut off too early | at most 1 in 20 of the quiet ends with a real follow-up | 2 of 42, benchmark |
| 2 | The listener answers | over 9 in 10, p90 under 1.5 s | 0.9 s median, replay |
| 3 | Never ended | at most 1 in 20 | 9 of 37 logged records heard over 100 s with no end |
| 4 | Speech end to ask, hands-free | median under 4 s | 5.3 s, one case |
| 4 | Speech end to ask, recording | under 15 s | 22 s median, 140 s p90 (its end was the recording's, not the phone's) |
| 5 | Hands-free share of the wakes that gave an entry | over half | 1 of 32 |

The targets are proposals. Under 30 wakes, read the cases, not the percentages.

```python
import json, sqlite3, sys
from datetime import datetime
from pathlib import Path
from statistics import median
SINCE = sys.argv[1]
LIFE = Path.home() / "Library/Application Support/Life"
ro = lambda p: sqlite3.connect(f"file:{LIFE / p}?mode=ro", uri=True)
ms = lambda iso: datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000
near = lambda a, b, by=1000: abs(a - b) <= by
since = ms(SINCE)

def told(v):
    v = sorted(v)
    return f"n={len(v)}" + (f" median={median(v):.1f} p90={v[int(.9 * (len(v) - 1))]:.1f} max={v[-1]:.1f}" if v else "")
def counts(v):
    return {k: v.count(k) for k in sorted(set(v), key=str)}

# Phone and voice server events: kept 14 days.
events = [(at, name, json.loads(f)) for at, name, f in ro("voice/archive.sqlite").execute(
    "select at, name, fields from events where at >= ? and (name glob 'hey_life.*' or name = 'wake.speech_end') order by at", [since])]
of = lambda name: [(at, f) for at, n, f in events if n == name]
ends = [f for _, f in of("hey_life.turn_end") if "complete" not in f]  # "complete": the old Smart Turn build
first = [f for f in ends if f.get("by") in ("quiet", "pages_stopped")]
print("1 ended by        ", counts([f.get("by", "none") for f in ends]))
print("1 he/someone spoke within 15 s", counts([f.get("resumed", "unknown") for f in first]))
print("1 ... after, s    ", told([int(f["resumed_in_ms"]) / 1000 for f in first if "resumed_in_ms" in f]))
print("3 ran out of time  ", sum(f.get("by") == "limit" for f in ends), "| no end logged, heard over 100 s:", sum("by" not in f and int(f.get("heard_ms", 0)) > 100_000 for f in ends))

log = [json.loads(line) for day in sorted((LIFE / "state/log").glob("*.jsonl")) if day.stem >= SINCE[:10]
       for line in day.open() if "hey-life-request-end" in line]
log = [l for l in log if ms(l["time"]) >= since]
calls = [l for l in log if l["category"][-1] == "hey-life-request-end.v1"]
runs = [l for l in log if l["msg"].startswith("run end")]
print("2 listener calls  ", counts([l["ok"] for l in calls]), "s:", told([l["ms"] / 1000 for l in calls]))
print("2 gave a line     ", counts([l["ok"] for l in runs]))

entries = ro("state/agent-service/agent-service.sqlite").execute(
    "select e.id, e.ask_key, e.asked_at, e.wake_start, s.value from thread_entry e left join cursor s"
    " on s.name = 'thread_speech_start:' || e.id where e.asked_at >= ? and e.deleted_at is null", [SINCE]).fetchall()
heard = {}
for line in (LIFE / "data/memory/ledger.jsonl").open():
    if '"wakeStart"' in line:
        ask = json.loads(line)
        heard.setdefault(ask["id"], ms(ask["after"]["wakeStart"]))
phone = [(ms(at), ms(wake), speech) for _, _, at, wake, speech in entries if wake]
spoken = [(ms(at), heard[key]) for _, key, at, wake, _ in entries if not wake and key in heard]
sent = of("hey_life.auto_sent")
jobs = [(ms(w), e and ms(e)) for w, e in ro("state/watch/voice.sqlite").execute(
    "select wake_start_at, wake_speech_end_at from transcription_jobs where wake_start_at >= ?", [SINCE])]
print("1 follow-ups he said after a send", sum(bool(s) and ms(s) - w > 1000 for _, w, s in phone))
print("4 hands-free, s   ", told([float(f["sinceSpeechEndS"]) for _, f in sent]))
print("4 recording, s    ", told([(at - end) / 1000 for at, w in spoken for start, end in jobs if end and near(start, w)]))

path = lambda w: next((("hands-free" if any(near(at, a, 5000) for a, _ in sent) else "his tap") for at, s, _ in phone if near(s, w)),
                      "recording" if any(near(s, w) for _, s in spoken) else "no entry")
endings = [f for _, f in of("hey_life.ended") if f["why"] != "joined"]
print("5 wakes           ", counts([path(int(f["start_ms"])) for f in endings]))
print("5 no entry, why   ", counts([f["why"] for f in endings if path(int(f["start_ms"])) == "no entry"]))
print("5 wakes, by recording marks", counts([path(s) for s, _ in jobs]))
print("5 not sent, why   ", counts([f["why"] for _, f in of("hey_life.auto_send_skipped")]))
```

### What today's logs cannot say

- **`last: 0` false alarms: not at all.** The shipped question always asks for a line and code takes 1 or more, so "not for
  Life" is never said. A `0` would be logged as no answer, like junk. Testing it needs a new prompt version. Until then "5 no entry, why"
  only counts wakes that gave nothing: false alarms, refusals and lost ones together.
- **Whether a close (`over`) came too early.** `resumed` means nothing there, since someone always talks on. It takes
  reading what was sent against the recording, case by case. This lists the recordings, without words:

  ```sh
  sqlite3 "file:$HOME/Library/Application Support/Life/state/watch/voice.sqlite?mode=ro" \
    "select id, wake_start_at, wake_speech_end_at from transcription_jobs where wake_closed = 1"
  ```

- **Who spoke again after a quiet end.** `resumed` counts any voice, a television's too, so it is the upper limit. "Follow-ups he said after a send" is
  the lower one: only his, and only those the phone sent.
- **Which wake a `hey_life.turn_end` belongs to.** It carries no wake start, so early cuts cannot be split by path.
- **Hands-free or his tap, for certain.** The entry does not say. The script calls it hands-free when the phone logged `auto_sent` within
  5 s of it, so one sent late after being offline counts as his tap.
- **A wake whose app was killed before it logged.** "By recording marks" counts it from the Mac's side. If that total is
  clearly higher than "5 wakes", endings are being lost.
- **Several "Hey Life" in one recording** keep one start and one end: the later ones count as no wake of their own.

If a week shows the split is needed, one field is enough: the wake's start in `hey_life.turn_end`.

## Checked and not checked

- The script ran on the stored events of 21 to 23 Dec: it opens every store and matches wakes to entries. The lines that need the new
  build (what ended it, the listener, the recording's wait, the endings) printed nothing, as expected. They were run on made-up rows and gave the right
  counts, but never on real ones.
- Ask to first output after #4750 is not measured: no ask has come since it was installed.
- The two replays behind "14 of 32" and "0.9 s" are step 2's, not repeated here. One person, three days.
