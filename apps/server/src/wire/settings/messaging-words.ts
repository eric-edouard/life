// The words of setup's Messaging step and of its sign-in, once for Life.app and Windows' setup page (`SETUP_CATALOG`).
// `{computer}` is `PC` or `Mac`, `{app}` the network's name, `{site}` a page's host, `{time}` how long it has run.

const WINDOW_METHOD =
  "Signs in through a private window on this {computer}, with your password or a code.";

export const MESSAGING_WORDS = {
  lead: "Choose the apps you use. If an app signs you out later, you can reconnect it in Life on your phone.",
  /** How each network signs in, by its name; `other` for one not listed. */
  methods: {
    instagram: WINDOW_METHOD,
    line: "Sign in with your LINE email, password, and phone PIN.",
    linkedin: WINDOW_METHOD,
    messenger: WINDOW_METHOD,
    other: "Connects locally through a bridge on this {computer}.",
    telegram:
      "Scan a QR code with Telegram on your phone, or link with your phone number.",
    whatsapp:
      "Scan a QR code with WhatsApp on your phone, or link with your phone number.",
  } satisfies Record<string, string>,
  /** Windows: a restart that failed is tried again by itself, a few times. */
  restartAgain:
    "{app} hasn’t started yet. Life keeps trying, so you can leave this page open.",
  restartFailed: "Life couldn’t restart {app}. Try again.",
  signIn: {
    anotherWay: "Use QR code instead",
    byPhone: "Use phone number instead",
    cancel: "Cancel",
    cancelled: "Setup cancelled. You can try again whenever you’re ready.",
    close: "Close",
    connected: "{app} connected.",
    copyCode: "Copy code",
    elapsed: "Elapsed {time}. Cancelling stops setup cleanly.",
    finishLater: "Finish later",
    firstTime:
      "First, Life installs Python and a private messaging server on this {computer}. Then it requests sign-in. This can take several minutes.",
    installed: "Server installed. Waiting for the sign-in instructions…",
    needsUpdate:
      "This sign-in step needs a newer Life app. Update Life, then try again.",
    next: "Continue",
    notAnswering: "Life isn't answering on this {computer} right now.",
    open: "Open {site}",
    /** Where each network's phone app scans a QR code. */
    scan: {
      telegram:
        "Open Telegram on your phone → Settings → Devices → Link Desktop Device, then scan this code.",
      whatsapp:
        "Open WhatsApp on your phone → Settings → Linked Devices → Link a Device, then scan this code.",
    } satisfies Record<string, string>,
    sending: "Signing in…",
    settingUp: "Setting up {app}…",
    /** Setup's stages as the gateway reports them (`SignInStage`), in order. */
    stages: [
      { id: "installing_python", words: "Installing private Python runtime…" },
      {
        id: "installing_server",
        words: "Downloading private messaging server…",
      },
      { id: "configuring", words: "Configuring messaging bridge…" },
      { id: "starting_server", words: "Starting local messaging server…" },
      { id: "waiting_bridge", words: "Waiting for the bridge to answer…" },
      { id: "starting_login", words: "Requesting sign-in instructions…" },
      { id: "opening_browser", words: "Opening…" },
      { id: "waiting_in_chrome", words: "Waiting in Chrome…" },
      { id: "verifying", words: "Verifying…" },
    ],
    title: "Connect {app}",
    tryAgain: "Try again",
    unreadable: "Life's sign-in response couldn't be read.",
    waiting: "Waiting for you in {app}…",
    /** Windows alone: the network's page is a browser window of its own, not a part of this one. */
    window: {
      lead: "Life opened a private window for {app}. Use your password, or a code sent to your phone. It closes by itself once you’re in.",
      title: "Use the window that opened to sign in",
    },
  },
  states: {
    connect: "Connect",
    connecting: "Connecting",
    ready: "Ready",
    restart: "Retry",
    restarting: "Retrying…",
    signBackIn: "Sign back in",
  },
  title: "Any messaging apps?",
};
