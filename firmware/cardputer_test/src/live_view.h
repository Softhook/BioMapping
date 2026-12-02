#pragma once

// The live readings screen: GSR, the GSR board's bias, GPS satellites and
// signal, battery and restarts, with a CSV line on the USB serial port every
// second. Used for long runs and for the case's GPS gap test
// (hardware/case/README.md, Test 2).
//
// Keys: Z = set the zero, G = GSR graph, R = reset the counters, Esc = back.

void live_enter(void);

// Every 100 ms, with gsr_tick_100ms()'s value, whichever screen is showing,
// so the graph already has the last 22 s when the screen opens.
void live_tick_100ms(float ns);

void live_second(void);

// Returns true when the screen should close.
bool live_key(int key);

void live_draw(void);
