"""PlatformIO build step (extra_scripts in platformio.ini).

Passes the exact build (../build_rev.py) to the motion logger, for the
"# Firmware" line at the top of every log.
"""

import os
import sys

Import("env", "projenv")  # noqa: F821  (provided by PlatformIO)

sys.path.insert(0, os.path.join(env["PROJECT_DIR"], ".."))  # noqa: F821
import build_rev  # noqa: E402

rev = build_rev.git_rev(["build_rev.py", "cardputer_motion"])

projenv.Append(  # noqa: F821
    CPPDEFINES=[("MOTION_GIT_REV", env.StringifyMacro(rev))]  # noqa: F821
)
print("Motion logger (%s)" % rev)
