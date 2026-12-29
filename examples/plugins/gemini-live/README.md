# Gemini Live plugin

Reference: a zero-dependency Bun plugin that adds live two-way voice conversations with Life through Google Gemini (`gemini-live-1`).

## Setup

1. Store your Gemini API key as a plugin secret:

```sh
bun life plugin secret gemini-live set GEMINI_API_KEY
```

2. Install and approve the plugin:

```sh
bun life plugin install examples/plugins/gemini-live
```

## Settings

Configured under **Settings > Plugins > Gemini Live**:

- **Voice**: prebuilt Gemini voice (`aoede` by default). Opening the list fetches voices from Google and plays a short spoken sample for each voice.
- **Language**: `Automatic` or one of 19 languages and accents.
- **Speed**: `Slower` (0.85x), `Normal` (1x), `Faster` (1.15x), or `Fastest` (1.3x). Applied on the phone or Mac during playback.
- **Soft ticks**: enabled by default. Plays a quiet short tone every 2.6 seconds while Life is working on an answer and nobody is speaking.

## Privacy

During an active voice conversation, this plugin sends microphone audio, recent Life messages, the current situation summary, contact names (up to 100, for spelling), and Life's answers to `generativelanguage.googleapis.com`. Nothing is sent before a conversation starts or after it ends. Turn it off by disabling or removing the `gemini-live` plugin.
