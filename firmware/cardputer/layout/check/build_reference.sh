#!/bin/bash
# Builds the reference program (reference.cpp) on this computer: the
# Cardputer's real recording-screen code with the real screen library
# (M5GFX), which PlatformIO downloads on the first firmware build. Needs
# SDL2 (brew install sdl2), which the screen library's computer version
# includes even though nothing here opens a window.
#
#   build_reference.sh NAME LAYOUT_DIR
#
# Builds build/reference_NAME with the layout in
# LAYOUT_DIR/screen_layout_values.h (make_header.py makes it).
#
# The screen library is compiled once into build/m5gfx/; delete build/ to
# start again.
set -euo pipefail
NAME=$1
LAYOUT_DIR=$(cd "$2" && pwd)
cd "$(dirname "$0")"

FW=../../..                      # firmware/
SRC=$FW/cardputer/src
M5GFX=$FW/cardputer/.pio/libdeps/cardputer/M5GFX/src
OUT=build
mkdir -p "$OUT/m5gfx"

if [ ! -d "$M5GFX" ]; then
    echo "The screen library isn't downloaded yet. Build the firmware once:" >&2
    echo "  cd firmware/cardputer && pio run" >&2
    exit 1
fi

SDL_FLAGS=$(sdl2-config --cflags 2>/dev/null || true)
SDL_LIBS=$(sdl2-config --libs 2>/dev/null || true)
if [ -z "$SDL_LIBS" ]; then
    echo "SDL2 not found: brew install sdl2" >&2
    exit 1
fi

# Floating point done one step at a time, as the editor's page does it, so
# the graph's curve comes out the same.
CFLAGS="-O1 -w -ffp-contract=off"

if [ ! -f "$OUT/m5gfx/done" ]; then
    echo "Compiling the screen library (once)..."
    for f in LGFXBase lgfx_fonts lgfx_v1_platforms lgfx_v1_panel lgfx_v1 lgfx_v1_touch; do
        clang++ -std=c++17 $CFLAGS $SDL_FLAGS -I"$M5GFX" -c "$M5GFX/lgfx/v1/$f.cpp" -o "$OUT/m5gfx/$f.o" &
    done
    for f in $(find "$M5GFX/lgfx" -name "*.c"); do
        clang $CFLAGS -I"$M5GFX" -c "$f" -o "$OUT/m5gfx/$(basename "$f" .c).o" &
    done
    wait
    touch "$OUT/m5gfx/done"
fi

INCLUDES="-Istubs -I$LAYOUT_DIR -I$SRC -I$FW/core -I$FW/vendor/minmea -I$M5GFX $SDL_FLAGS"
OBJ=$OUT/obj_$NAME
mkdir -p "$OBJ"

clang $CFLAGS -std=c11 -I$FW/core -I$FW/vendor/minmea -c "$FW/core/biomap_screen.c" -o "$OBJ/biomap_screen.o"
clang++ -std=c++17 $CFLAGS $INCLUDES -c "$SRC/screen_cardputer.cpp" -o "$OBJ/screen_cardputer.o"
clang++ -std=c++17 $CFLAGS $INCLUDES -c "$SRC/large_ui_cardputer.cpp" -o "$OBJ/large_ui_cardputer.o"
clang++ -std=c++17 $CFLAGS $INCLUDES -c reference.cpp -o "$OBJ/reference.o"
clang++ "$OBJ/reference.o" "$OBJ/screen_cardputer.o" "$OBJ/large_ui_cardputer.o" \
    "$OBJ/biomap_screen.o" "$OUT"/m5gfx/*.o $SDL_LIBS -o "$OUT/reference_$NAME"
echo "Built $(pwd)/$OUT/reference_$NAME"
