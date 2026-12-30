# ChatGPT Live plugin

Reference: a zero-dependency Bun plugin that adds live two-way voice conversations with Life through OpenAI's Realtime API (`gpt-realtime-2.1`).

## Setup

1. Store your OpenAI API key as a plugin secret (ChatGPT Pro / Business subscribers can link their included monthly API credits to their OpenAI API org):

```sh
bun life plugin secret set chatgpt-live OPENAI_API_KEY --stdin
```

2. Install and approve the plugin:

```sh
bun life plugin install examples/plugins/chatgpt-live
```

## Settings

Configured under **Settings > Plugins > ChatGPT Live**:

- **Voice**: built-in OpenAI Realtime voice (`marin` by default). All 10 voices (`marin`, `cedar`, `alloy`, `ash`, `ballad`, `coral`, `echo`, `sage`, `shimmer`, `verse`) speak any language. Tapping a voice plays a short sample.
- **Language**: `Automatic` or one of 19 languages and accents.
- **Speed**: `Slower` (0.85x), `Normal` (1x), `Faster` (1.15x), or `Fastest` (1.3x). Applied on the phone or Mac during playback.
- **Soft ticks**: enabled by default. Plays a quiet short tone every 2.6 seconds while Life is working on an answer and nobody is speaking.

## Conversation

- Incoming 16 kHz microphone audio from Life is upsampled to 24 kHz PCM16 for OpenAI Realtime; 24 kHz PCM16 replies play directly.
- Every question goes to Life with both versions: the transcript of what you said, and what ChatGPT understood.
- What lands in the Life chat while you talk (`liveVoice.context`) reaches ChatGPT silently: you can ask about it aloud.
- What ChatGPT answers by itself, like small talk, is sent to Life at the end of the turn (`liveVoice.exchanged`) and shows in the chat as answered by the voice.

## Privacy

During an active voice conversation, this plugin sends microphone audio, your last six exchanges with Life, what is asked and answered in the Life chat meanwhile, up to five names that sound like a name you said when the voice looks it up, and Life's answers to `api.openai.com`. What is on your screen and what you hid in Life never go there. Nothing is sent before a conversation starts or after it ends. Turn it off by disabling or removing the `chatgpt-live` plugin.
