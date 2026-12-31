# When the skin sensor loses power for a moment

How the firmware notices a very short power break on our board, and what it
does about it. The code is in `firmware/core/gsr_sensor.c`, shared by the
Cardputer and the Flipper.

**Status (31 December 2026):** passes the host tests and a circuit
simulation. Not yet tried on a real board (see [Still to check](#still-to-check)).

## The short version

- After a power break of about 2 to 45 ms, the ADC (the ADS1115, the chip that
  measures the skin signal) forgets its settings and answers 0 to every read.
- On drier skin the old code didn't notice. It recorded 0 until you left the
  screen.
- Now an exact 0 makes the code ask the ADC for its settings. If they are gone,
  it writes them again and throws that 0 away.
- If the break comes during the 0.5 V check at the start of a recording, the
  check is given up and the last good value is kept.

## The problem

When the ADC powers up, it waits to be told what to do. Until then it measures
nothing, and its result stays at exactly 0.

The code already handled two cases:

- **A longer break.** After 50 failed reads in a row (about 50 ms on the
  Cardputer), the sensor counts as lost. When it answers again, the code writes
  the settings again.
- **A short break on sweatier skin.** The zeros look like a weak signal, so the
  code turns the gain up. That writes the settings again, by luck.

A short break on drier skin fell between the two. Below about 3 µS the gain is
already at its highest (it can stay there up to about 11 µS), so there was
nothing to turn up, and nothing wrote the settings again.

A brief bad contact in the 5 V wire could cause this on rev G. On rev H, the
on/off wire to G6 is a second place it could happen.

## What the code does now

After each successful read:

1. **Is the reading exactly 0?** If not, carry on as before. Reads just after a
   change of settings are ignored anyway, so they aren't checked.
2. **Read the settings back** and compare them with the last ones written. The
   top bit is left out, because it only says whether a measurement is running.
3. **Same settings:** it is a true 0. Keep it.
4. **Different settings:** the ADC has restarted. Write the settings again and
   throw this reading away.
5. **Can't read the settings:** count it as a failed read and don't use the 0.

### Why check only on a 0?

A restarted ADC always gives exactly 0, so nothing is missed by waiting for
one. With the cuffs on, exact zeros should be rare, so a normal recording costs
nothing extra. The first 0 is caught, so none reach the recording.

With the cuffs off the reading sits close to 0, so true zeros are common:
roughly 20 to 65 a second in a simulation. Each costs one extra short read, and
the reading rate stays the same.

### Why not repeat the 0.5 V check?

At the start of each recording the code measures the 0.5 V supply once and uses
that value for the whole file. After a power break this supply needs up to
about half a second to recover.

The first version of this fix repeated the check straight away. After a 3 to
10 ms break the supply was still low, but close enough to be accepted, and the
whole recording came out 2 to 9 % too high. So the check now counts as failed,
and the last good value stays in use.

## How it was tested

- **Host tests** (`firmware/tests/test_gsr_sensor.c`) use a pretend ADC that can
  lose power. They cover breaks of 0, 3, 20 and 45 ms, a break during the 0.5 V
  check, and a true 0. The old code fails the first, and the first version of
  the fix fails the second.
- **A simulation of the whole circuit,** feeding the real sensor code: 126 runs
  with breaks of 2 to 300 ms, at three skin levels, some of them during the
  0.5 V check. Every run used the right 0.5 V value and ended within 0.6 % of
  the true reading.
- **Random breaks:** 25,000 runs of the real sensor code with a pretend ADC,
  with single breaks, a wire that chatters on and off, and failed messages. None
  stayed at 0, and the settings were right again after every one. The only
  errors left were from 0.5 V checks made while that supply was recovering (see
  the next section).
- **Mains hum:** the results are identical with and without the change.

## What it doesn't fix

- **The dip.** The circuit itself needs a moment to recover, so two or three
  rows can still read 4 to 25 % low. The jump back up could look like a skin
  response.
- **There is no mark in the file.** Nothing in the recording says a break
  happened, so a loose wire is easier to miss than before. The GPS shares the
  same power, so it should lose its position at the same moment, which is a
  clue.
- **A recording started just after a break** (within about a third of a second)
  can still read high throughout, by up to about 10 %, as it could before.
- **Scrambled settings without a restart.** If a partial dip changed the
  settings but the readings weren't 0, the code wouldn't notice. This seems
  unlikely.

## Still to check

1. **On a real Cardputer, cuffs off, open Diagnostics.** `Hz` should be about
   980 and `OK` about 100%, as before. If the ADC didn't give its settings back
   correctly, both would drop, because the code would keep writing them again.
2. **A real restart.** A temporary test build could send the ADC its reset
   command during a recording. That copies a power break without touching a
   wire. The reading should carry on, with no zeros.
