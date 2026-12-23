# Connect your assistant

How-to: let Claude, ChatGPT or any other MCP client read your Life. You need Life running and your phone paired. The
iPhone app needs nothing more: it reaches your computer directly, encrypted end to end.

Claude.ai, the Claude apps and ChatGPT call from their makers' servers, so they reach Life at a public address: your
web address below. Only Life's sign-in stands in front of it: nothing is served before an app you paired signs in.

## Your web address

Once the web relay is live, Life gives your computer its own public address with nothing to install:
`https://<name>.hostedbyme.app/mcp`, a random name or one you pick at setup. It comes once your phone is paired (the
phone app proves the install by itself). Your computer holds the address's certificate, so the traffic is encrypted all the
way to it: the relay passes it on without being able to read it. `bun life web-address status` shows the address. If
your connector already has an address of its own (a tunnel you set up), Life keeps it.

The same address shows the pages you ask Life to make: “build me a small game and send me the link” gives a link anyone can
open, without an account, while your computer is awake and online. Ask Life to take a page down and its link stops working.

On Windows, choose a name before pairing or keep the random one. Life checks availability after pairing.
If the name is taken, open **Set up Life** from the tray and select **Web address**. You can replace a random
address once. Both names remain public in certificate logs and lead to this computer. Apps may ask you to sign
in again if your connector uses the new address. A tunnel or disabled connector stays as you set it.

## Your address and a pairing code

Your iPhone shows the address, ending in `/mcp`, with a copy button and **Get a pairing code**: Settings, then Devices
and pairing, "Connect an assistant".

Life's menu, **Pair an app…**, shows the same address (**Connector address**, ending in `/mcp`) with a **Copy**
button. When your assistant asks for a pairing code, type the six characters from **Get a pairing code** on your iPhone
or under the QR code in **Pair an app…** on your Mac. A code lasts 5 minutes and works once.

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
claude mcp add --transport http life https://your-name.hostedbyme.app/mcp
```

Run `/mcp` in Claude Code, pick life and authenticate: the approval page opens in your browser.

Or install Life's plugin for Claude, which bundles the same connector (asking for the address once) and Life's skills:

```sh
claude plugin marketplace add <your Life checkout>/apps/claude-plugin
claude plugin install life@life
```

Use one or the other, not both.

With your agents on (the agent service), Life keeps Ask Life's main session standing from the start. Settings ›
Phone › More › Diagnostics on your phone shows each agent's health, and says when one is not listening.

## Any other MCP client

Grok, Hermes Agent, OpenClaw and any app that can add a remote MCP server with sign-in reach Life the same way: give it
the address, and type the pairing code when Life's approval page asks for it.

## Check it works

Ask about something from the last week.

## From a checkout

For development, the pairing button is a command. It acts on the checkout's own state, not the app's: for an app
install, use the button.

```sh
bun life pair               # prints a pairing code
```

## The setup interview

Life asks the setup interview on your phone right after pairing: tell it what's going on in your life, and it fills your directory from what you say and ends on a first small thing it can do.

Next: [your agents](agent.md).
