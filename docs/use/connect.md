# Connect your assistant

How-to: let Claude, ChatGPT or any other MCP client read your Life. You need Life running and [Tailscale](https://tailscale.com) installed
and signed in on the same Mac. The iPhone app needs none of this: it reaches your Mac directly, encrypted end to end.

Your assistant reaches Life at an address on your Mac's Tailscale name, like
`https://your-mac.your-tailnet.ts.net/mcp`. Claude.ai, the Claude apps and ChatGPT call from their makers' servers, so
for them that address has to be public, through Tailscale Funnel. Only Life's sign-in stands in front of it: nothing
is served before an app you paired signs in. Claude Code runs on your own devices and can keep the address private to
your tailnet.

## Your web address

Once the web relay is live, Life gives your Mac its own public address with nothing to install:
`https://<name>.hostedbyme.app/mcp`, a random name or one you pick at setup. It comes once your phone is paired (the
phone app proves the install by itself). Your Mac holds the address's certificate, so the traffic is encrypted all the
way to it: the relay passes it on without being able to read it. `bun life web-address status` shows the address. If
your connector already has an address (a tunnel below), Life keeps it.

Until then, use Tailscale:

## Put Life on your tailnet

Life.app has no button for this yet. From a checkout,
pointed at Life.app's settings:

1. Run `LIFE_STATE_DIR="$HOME/Library/Application Support/Life/state" bun life connect --public`, or without
   `--public` if you will only use Claude Code. The first time, Tailscale may ask you to allow Funnel for this Mac;
   follow its link, then run it again.
2. Copy the address it prints, ending in `/mcp`.

When your assistant asks for a pairing code, open Life's menu and press **Pair an app…**, then type the six
characters under the QR code. A code lasts 5 minutes and works once.

## Claude.ai and the Claude apps

In Claude.ai, open **Settings**, then **Connectors**, and add a custom connector named Life with the address. Press
**Connect**: Life's approval page opens and asks for a pairing code. The connector then shows in every Claude app on
your account.

## ChatGPT

In ChatGPT's settings, under **Apps and Connectors**, turn on developer mode and create a connector named Life with the
address and OAuth sign-in. OpenAI moves these menus from time to time; its help page on custom connectors has the
current path. ChatGPT then opens Life's approval page and asks for a pairing code. Start a new chat with the connector
turned on.

## Claude Code

```sh
claude mcp add --transport http life https://your-mac.your-tailnet.ts.net/mcp
```

Run `/mcp` in Claude Code, pick life and authenticate: the approval page opens in your browser.

Or install Life's plugin for Claude, which carries the same connector (it asks for the address once) and, in a session
of one of your agents that you open yourself, gives the agent its agent tool server, its packet and the send guard:

```sh
claude plugin marketplace add <your Life checkout>/apps/claude-plugin
claude plugin install life@life
```

Use one or the other, not both.

With your agents on (the agent service), Life keeps two of them from the start: Ask Life's main session and the caretaker, who
fixes what you complain about. Each agent's session on Claude is listed in your Claude app after its first turn; drag
them into a group named "Life Agents" to keep them together. Leave an agent's session closed in the app when you are
done with it: while the app holds it open, that agent's wakes wait. Settings › Diagnostics on your phone shows each
agent's health, and says when one is held open, not listening, or not in the group.

## Any other MCP client

Grok, Hermes Agent, OpenClaw and any app that can add a remote MCP server with sign-in reach Life the same way: give it
the address, and type the pairing code when Life's approval page asks for it.

## Check it works

Ask about something from the last week.

## From a checkout

For development, the two buttons are commands. They act on the checkout's own state, not the app's: for an app
install, use the buttons.

```sh
bun life connect            # on your tailnet
bun life connect --public   # through Funnel
bun life pair               # prints a pairing code
```

## The setup interview

Life asks the setup interview on your phone right after pairing: tell it what's going on in your life, and it fills your directory from what you say and ends on a first small thing it can do.

Next: [your agents](agent.md).
