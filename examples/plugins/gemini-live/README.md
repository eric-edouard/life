# Gemini Live plugin

Reference: a zero-dependency Bun plugin that adds live two-way voice conversations with Life through Google Gemini (`gemini-live-1`).

## Setup

1. Store your Gemini API key as a plugin secret:

```sh
bun life plugin secret set gemini-live GEMINI_API_KEY --stdin
```

2. Install and approve the plugin:

```sh
bun life plugin install examples/plugins/gemini-live
```

## Settings

Configured under **Settings > Plugins > Gemini Live**:

- **Voice**: prebuilt Gemini voice (`aoede` by default). Opening the list fetches every prebuilt voice from Google (about 2,150). The 30 named voices speak any language; the others are made for one language, and are listed by how Google describes their sound. Tapping a voice plays a short sample, in its own language.
- **Language**: `Automatic` or one of 19 languages and accents.
- **Speed**: `Slower` (0.85x), `Normal` (1x), `Faster` (1.15x), or `Fastest` (1.3x). Applied on the phone or Mac during playback.
- **Soft ticks**: enabled by default. Plays a quiet short tone every 2.6 seconds while Life is working on an answer and nobody is speaking.

## Conversation

- Every question goes to Life with both versions: the transcript of what you said, and what Gemini understood.
- What lands in the Life chat while you talk (`liveVoice.context`) reaches Gemini silently: you can ask about it aloud.
- What Gemini answers by itself, like small talk, is sent to Life at the end of the turn (`liveVoice.exchanged`) and shows in the chat as answered by the voice.

## Privacy

During an active voice conversation, this plugin sends microphone audio, your last six exchanges with Life, what is asked and answered in the Life chat meanwhile, up to five names that sound like a name you said when the voice looks it up, and Life's answers to `generativelanguage.googleapis.com`. What is on your screen and what you hid in Life never go there. Nothing is sent before a conversation starts or after it ends. Turn it off by disabling or removing the `gemini-live` plugin.
