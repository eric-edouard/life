"""The messaging server's file-name check, run with the installed server's own Python on Windows.

Any page can ask the server for a file by name, so a name Windows reads specially must never reach the disk.
`packaged-homeserver.ts` runs it.
"""

import itertools

from synapse.media.filepath import MediaFilePaths, _validate_path_component

DEVICES = [
    "con",
    "prn",
    "aux",
    "nul",
    "conin$",
    "conout$",
    *(f"com{n}" for n in range(10)),
    *(f"lpt{n}" for n in range(10)),
]
REFUSED = {
    "Synapse's own": ["", ".", "..", "a/b", "a\\b", "a b", "a\0", "a\n", "é", "a%2e"],
    "a colon": ["C:", "a:b", "example.com:8448", "[::1]"],
    "a trailing dot": ["a.", "a..", "..."],
    "a device": [
        form
        for name in DEVICES
        for form in (name, name.upper(), name.title(), f"{name}.txt", f"{name}.a.b")
    ],
}
ALLOWED = [
    "GerZNDnDZVjsOtardLuwfIBg",
    "a-b_c",
    ".hidden",
    "life.local",
    "[1]",
    "32-32-image-png-crop",
    "console",
    "com",
    "com10",
    "lpt",
    "nul1",
    "auxiliary.txt",
    "a.con",
]

wrong = []
for name in itertools.chain.from_iterable(REFUSED.values()):
    try:
        _validate_path_component(name)
        wrong.append(f"allowed {name!r}")
    except ValueError:
        pass
for name in ALLOWED:
    try:
        _validate_path_component(name)
    except ValueError:
        wrong.append(f"refused {name!r}")

# Through the paths themselves: a file of this server's, and one said to come from another.
paths = MediaFilePaths("media_store")
paths.local_media_filepath("GerZNDnDZVjsOtardLuwfIBg")
paths.remote_media_filepath("example.com", "GerZNDnDZVjsOtardLuwfIBg")
for server, media in (
    ("example.com:8448", "GerZNDnDZVjsOtardLuwfIBg"),
    ("nul", "GerZNDnDZVjsOtardLuwfIBg"),
    ("example.com", "abcdnul"),
):
    try:
        paths.remote_media_filepath(server, media)
        wrong.append(f"allowed a path of {server!r}, {media!r}")
    except ValueError:
        pass

if wrong:
    raise SystemExit("file names: " + "; ".join(wrong))
print("file names: every refused and allowed one answered as it should")
