"""Write or verify the Life disk image without starting Finder on the runner."""

import sys
from pathlib import Path

mode, mount, *wheels = sys.argv[1:]
sys.path[:0] = wheels
from ds_store import DSStore
from mac_alias import Alias

root = Path(mount).resolve()
art = root / ".background" / "installer.tiff"
store = str(root / ".DS_Store")
positions = {"Life.app": (170, 254), "Applications": (510, 254)}
window = {
    "WindowBounds": "{{120, 100}, {680, 468}}",  # Includes the title bar.
    "ShowStatusBar": False,
    "ShowToolbar": False,
    "ShowPathbar": False,
    "ShowSidebar": False,
    "ContainerShowSidebar": False,
    "ShowTabView": False,
    "PreviewPaneVisibility": False,
}
icons = {
    "viewOptionsVersion": 1,
    "backgroundType": 2,
    "arrangeBy": "none",
    "iconSize": 128.0,
    "textSize": 13.0,
    "labelOnBottom": True,
    "showItemInfo": False,
    "showIconPreview": True,
    "scrollPositionX": 0.0,
    "scrollPositionY": 0.0,
}

if mode == "write":
    (root / ".layout-space").unlink()
    with DSStore.open(store, "w+") as layout:
        layout["."]["vSrn"] = ("long", 1)
        layout["."]["vstl"] = ("type", b"icnv")
        layout["."]["icvl"] = ("type", b"icnv")
        layout["."]["bwsp"] = window
        background = Alias.for_file(str(art))
        background.volume.posix_path = None  # The private build mount is temporary.
        layout["."]["icvp"] = dict(icons, backgroundImageAlias=background.to_bytes())
        for name, point in positions.items():
            layout[name]["Iloc"] = point
elif mode == "check":
    if art.read_bytes() != Path(__file__).with_name("installer.tiff").read_bytes():
        raise ValueError("Unexpected installer artwork")
    with DSStore.open(store, "r") as layout:
        view = layout["."]["icvp"]
        alias = Alias.from_bytes(view.pop("backgroundImageAlias"))
        if (
            alias.target.cnid != art.stat().st_ino
            or alias.volume.posix_path is not None
            or alias.target.filename != art.name
            or alias.target.posix_path != "/.background/installer.tiff"
        ):
            raise ValueError("Wrong installer background alias")
        if (
            view != icons
            or layout["."]["bwsp"] != window
            or layout["."]["vstl"][1] != b"icnv"
            or layout["."]["icvl"][1] != b"icnv"
        ):
            raise ValueError("Wrong Finder view")
        for name, point in positions.items():
            if layout[name]["Iloc"] != point:
                raise ValueError(f"Wrong Finder position for {name}")
else:
    raise ValueError("Unknown Finder layout operation")
