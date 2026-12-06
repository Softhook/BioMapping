#pragma once

// The status line printed on USB once a second ("t=12 rec=1 ns=..."), for
// watching a long run from a computer. tools/hw_test.py reads it, so its
// fields keep their names and order; new ones go on the end.

#include <stdint.h>

// Prints one status line. `key_count`: every keyboard key press so far,
// for the typing test.
void status_log_cardputer_print(uint32_t key_count);
