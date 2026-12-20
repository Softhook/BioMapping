# PlatformIO runs this before every firmware build (extra_scripts in
# platformio.ini): it remakes layout/screen_layout_values.h from
# layout/screens.json, so the firmware always draws the saved layout.
import os
import sys

Import("env")  # noqa: F821 (PlatformIO provides it)

sys.path.insert(0, os.path.join(env.subst("$PROJECT_DIR"), "layout"))  # noqa: F821
import make_header  # noqa: E402

try:
    if make_header.write_header():
        print("Screen layout: remade layout/screen_layout_values.h from screens.json")
except (OSError, ValueError, KeyError) as e:
    sys.exit(f"Screen layout: {e}")
