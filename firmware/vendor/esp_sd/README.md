# ESP-IDF's SD card driver

An unchanged copy of the SD card driver from
[ESP-IDF v5.5.5](https://github.com/espressif/esp-idf/tree/v5.5.5)
(`components/sdmmc` and `components/esp_driver_sdspi`), by Espressif Systems,
under the Apache License 2.0 ([LICENSE](LICENSE)).

**The Cardputer firmware doesn't use this copy.** It gets the same driver,
already built, with PlatformIO. The copy is here so
[tests/test_card_driver.cpp](../../tests/test_card_driver.cpp) can build and
run the driver on a computer with a pretend card.

Don't edit these files. When the firmware moves to another ESP-IDF version
(`esp_idf_version.h` in PlatformIO's packages says which), fetch that version
of all of them.
