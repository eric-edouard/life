# Set up voice

How-to: add your recorded conversations to Life. Voice is optional; everything else works without it.

Voice is Life's voice layer: your phone records your conversations through the pendant, the voice server on your Mac
transcribes them, tells the speakers apart and keeps where you were, and Life turns them into voice units. Life keeps
short quotes, not transcripts, with one exception: what you ask your agent out loud is kept word for word (up to
50,000 characters), so the agent gets your exact request.
The phone app and the voice server are in this repository: [their README](../../docs/voice/README.md) sets them up.
This page assumes they run.

With voice on, Life also gets:

- what was said in conversations, searchable word for word;
- where you were, from the places the voice server saw you stay;
- "hey Life", which marks what you say next as one to remember and answers it as Ask Life would: your phone says "Life
  heard you", and the answer, or why Life couldn't do it, shows in the thread.

## Check which iPhone is connected

Turn on **Settings → Bluetooth** on this iPhone. If Life needs permission, allow Bluetooth for Life in
Settings. Open **Pendant** in Life on this iPhone. A steady blue light on an Omi can’t tell you which phone has the
connection. You can check in Life even if the Omi doesn’t appear in iPhone Bluetooth settings.
If it’s still waiting, try turning off Bluetooth on your old phone and scanning again. **Cancel pairing and finish later**
stops the search. Start again in Life’s Settings when you’re ready.

Paired means Life remembers the pendant. Connected means this iPhone has a live link. Some Omi models
disconnect between syncs. The last sync time tells you when this iPhone last caught up with a pendant.

If Life offers an Omi update during pairing, keep it near the iPhone, charge it and tap **Update now**.
Life checks the version after it restarts. If it restarts twice on the old version and Life can read it,
Life keeps syncing on that version. Otherwise you can finish setup without pairing.
Omi CV1 versions 3.0.20 and 3.0.21 can sync and stream live audio. Life skips wireless updates on
these versions because some units can’t install them.

In **Settings → Phone → Text and messaging → Diagnostics**, **Live audio** means your iPhone has opened the Omi audio stream.
To check that recordings are reaching your computer, compare **Audio waiting on the phone** with the
latest time in **Just heard** on the Pendant page. The time to catch up at the top covers only the
transfer from the pendant to the phone.

## Help Life recognize your voice

Your iPhone asks for it during setup, on **Teach Life your voice**. Tap **Start reading**. **Later** leaves it for the
end of setup, and **Hey Life** on the Pendant page or in **Settings → Pendant** opens it anytime, at the step still missing.

You can also do it on your computer: choose **Teach Life your voice…** in Life's menu and read the sentence near your
pendant, on your own. When it reaches the computer, usually in about a minute, play it and choose **That’s me**.
**Not me** saves nothing and listens again.

Life acts on “Hey Life” only in your voice, so until your voice is set up it answers each one with
**Life didn’t know your voice yet**. Open it in the chat and tap **Record your voice**, or teach it in Life’s setup on
your computer or in **Settings → Pendant → Hey Life** on your phone. Life doesn’t repeat the request by itself: ask again.

If Life didn’t recognize your voice, tap **That was me** under it in the chat, listen, then tap **Me**. Life learns your
voice and does what you asked. A message it writes for you waits for your **Send**.

Closing it during setup returns you to the same page. You can try again if you haven’t saved a profile.

On your iPhone:

In **Voice recognition** you can record on the spot: tap **Record your voice**, then **Start**, and read aloud for at
least 10 seconds. Tap **Stop**, play the sample, then choose **Only my voice, save it** or **Record again**. If Life
has clips to check, play each one and choose **That’s me** or **Not me**. **Record with your pendant** opens these steps:

1. Wear your pendant as usual and tap **Start reading**. If it is still sending older recordings, reading starts by itself
   after them. **Use my iPhone** records with your iPhone instead.
2. In a quiet spot, read the lines aloud at your usual pace. It stops by itself after 20 seconds, or tap **I’ve read it all**.
3. Play what Life heard. If it is only you, tap **Only me**: that saves it. **Read again** starts over.
   If it wasn’t saved, tap **Save again**.
4. With a pendant, say “Hey Life” once to try it. **Not now** skips it.

The separate setup clip stays in memory on your phone until you save or leave. Only **Only me** sends it to your paired computer.
Local speech recognition checks the clip and keeps a voice profile. The sample is never sent for cloud transcription
or saved as a separate recording. The pendant still records, processes and backs up the exercise like any
other audio, even if you cancel. If Life cannot verify the timing or gets only part of the recording,
try again after syncing, or choose the iPhone microphone.
Life skips the time of the phone recording and playback when transcribing pendant speech. If an Omi timestamp
is off, it can still pick up some of those words. **No audio waiting** means the queues are empty. Check the
time under **Just heard** to see when Life last transcribed speech.

**Practice “Hey Life”** is optional: say it once at each of three prompts, and the recording stops by itself.
It keeps a separate local clip on your paired computer when you save it.
Phone detection starts off. Saving your voice with a paired pendant turns it on. Leaving keeps your current choice.
To turn it on or off, go to **Settings → Pendant → Hey Life**.
Allow notifications for Life to see “Life is listening…”. That alert means the phone heard a possible wake phrase.
Check the conversation for the result. Without the alert, the computer can still
recognize a request later when the recording reaches it.
Voice enrollment works independently. No install provisions the offline training inputs today (the
cached standard encoder, room and noise pools, packed public “Hey Life” phrase set and local public
background speech), so an unprovisioned computer runs no training and downloads no training assets.

## In the app

1. Open Life and pick your languages. English, French, German, Spanish, Italian and Portuguese work on your Mac.
   If you choose cloud speech for other languages, Life uses OpenRouter and asks you to connect it if needed.
   Continue to start voice and turn on **Pendant**.
   Life.app runs voice on this Mac from then on, even while Life is closed. To bring recordings
   from another Mac, open Life, choose **Pendant**, then **Import recordings**.
2. Setup's last step shows a QR code (later: **Pair an app…** in Life's menu). Scan it with your iPhone's
   Camera: one scan pairs the phone with Life and with voice.

Life's menu shows **Voice** and **Pendant**, each with a dot, red when something is wrong. A conversation's words are
searchable within minutes; its episodes and facts come after the night's run.

## From a checkout

`sources` is the whole list, so name every source you want on, the ones already on included:

```sh
bun life settings set voice.url https://voice.your-tailnet.ts.net sources '["voice","imessage","mail","notes"]' --said "my voice server" --yes
echo 'VOICE_TOKEN=<the token>' >> .env
```

`bun life settings` shows the current list. Restart the watcher afterwards.

Next: [your agents](agent.md).
