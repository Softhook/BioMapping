// The recording screens' layout, made from screens.json by make_header.py
// at every firmware build and whenever the layout editor saves: don't change
// it here, change screens.json with the editor (README.md in this folder).
// The types are in src/screen_layout.h.
#pragma once

namespace screen_layout {

namespace menu_normal {
constexpr LayoutBox  row   = {2, 25, 236, 17};
constexpr LayoutText label = {10, 10, 34, LargeAlign::Left, 0, 220};
constexpr LayoutText value = {234, 234, 34, LargeAlign::Right, 0, 220};
}  // namespace menu_normal

namespace menu_large {
constexpr LayoutText label            = {120, 120, 80, LargeAlign::Centre, 18, 232};
constexpr LayoutText label_with_value = {120, 120, 66, LargeAlign::Centre, 18, 232};
constexpr LayoutText value            = {120, 120, 100, LargeAlign::Centre, 12, 232};
}  // namespace menu_large

namespace gps_gsr {
constexpr LayoutBox  graph      = {0, 34, 240, 101};
constexpr LayoutText zoom       = {5, 5, 125, LargeAlign::Left, 0, 80};
constexpr LayoutText gps        = {5, 5, 15, LargeAlign::Left, 0, 80};
constexpr LayoutText reading    = {235, 216, 15, LargeAlign::Right, 0, 120};
constexpr LayoutText time       = {98, 98, 15, LargeAlign::Centre, 0, 80};
constexpr LayoutBox  mark       = {221, 6, 17, 17};
constexpr LayoutText cuffs1     = {119, 119, 70, LargeAlign::Centre, 0, 232};
constexpr LayoutText cuffs2     = {120, 120, 89, LargeAlign::Centre, 0, 232};
constexpr LayoutBox  sd_band    = {0, 0, 240, 23};
constexpr LayoutText sd_text    = {4, 4, 13, LargeAlign::Left, 0, 232};
constexpr LayoutBox  armed_bar  = {0, 113, 240, 22};
constexpr LayoutText armed_text = {120, 120, 124, LargeAlign::Centre, 0, 232};
constexpr LayoutBox  hold_bar   = {0, 113, 240, 22};
constexpr LayoutText hold_text  = {120, 120, 124, LargeAlign::Centre, 0, 232};
}  // namespace gps_gsr

namespace gsr_only {
constexpr LayoutBox  graph     = {0, 34, 240, 101};
constexpr LayoutText zoom      = {5, 5, 125, LargeAlign::Left, 0, 80};
constexpr LayoutText span      = {5, 5, 15, LargeAlign::Left, 0, 80};
constexpr LayoutText reading   = {235, 216, 15, LargeAlign::Right, 0, 120};
constexpr LayoutText time      = {98, 98, 15, LargeAlign::Centre, 0, 80};
constexpr LayoutBox  mark      = {221, 6, 17, 17};
constexpr LayoutText cuffs1    = {119, 119, 70, LargeAlign::Centre, 0, 232};
constexpr LayoutText cuffs2    = {120, 120, 89, LargeAlign::Centre, 0, 232};
constexpr LayoutBox  sd_band   = {0, 0, 240, 23};
constexpr LayoutText sd_text   = {4, 4, 13, LargeAlign::Left, 0, 232};
constexpr LayoutBox  hold_bar  = {0, 113, 240, 22};
constexpr LayoutText hold_text = {120, 120, 124, LargeAlign::Centre, 0, 232};
}  // namespace gsr_only

namespace gps_gsr_large {
constexpr LayoutBox  band      = {0, 0, 240, 36};
constexpr LayoutText status    = {120, 120, 17, LargeAlign::Centre, 18, 232};
constexpr LayoutText time      = {120, 120, 57, LargeAlign::Centre, 18, 232};
constexpr LayoutText message   = {120, 120, 57, LargeAlign::Centre, 18, 232};
constexpr LayoutText gps       = {120, 120, 92, LargeAlign::Centre, 18, 232};
constexpr LayoutText cuffs     = {120, 120, 119, LargeAlign::Centre, 12, 232};
constexpr LayoutBox  hold_bar  = {0, 113, 240, 22};
constexpr LayoutText hold_text = {120, 120, 124, LargeAlign::Centre, 9, 232};
}  // namespace gps_gsr_large

namespace gsr_only_large {
constexpr LayoutBox  graph     = {0, 36, 240, 99};
constexpr LayoutText zoom      = {5, 5, 123, LargeAlign::Left, 9, 80};
constexpr LayoutText span      = {234, 234, 123, LargeAlign::Right, 9, 80};
constexpr LayoutText reading   = {4, 4, 16, LargeAlign::Left, 18, 226};
constexpr LayoutText time      = {236, 236, 16, LargeAlign::Right, 12, 90};
constexpr LayoutBox  mark      = {124, 8, 20, 20};
constexpr LayoutText cuffs1    = {120, 120, 71, LargeAlign::Centre, 18, 232};
constexpr LayoutText cuffs2    = {120, 120, 101, LargeAlign::Centre, 18, 232};
constexpr LayoutBox  sd_band   = {0, 0, 240, 34};
constexpr LayoutText sd_text   = {120, 120, 16, LargeAlign::Centre, 18, 232};
constexpr LayoutBox  hold_bar  = {0, 113, 240, 22};
constexpr LayoutText hold_text = {120, 120, 124, LargeAlign::Centre, 9, 232};
}  // namespace gsr_only_large

}  // namespace screen_layout
