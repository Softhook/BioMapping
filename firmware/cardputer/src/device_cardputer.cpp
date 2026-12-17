#include "device_cardputer.h"

#include <esp_mac.h>

#include "biomap_format.h"
#include "device_name.h"

const char* device_cardputer_own_name(void) {
    static char name[DEVICE_NAME_MAX];
    if(name[0] == '\0') {
        uint8_t mac[6] = {};
        esp_efuse_mac_get_default(mac);
        device_name_format(mac, name, sizeof(name));
    }
    return name;
}

const char* device_cardputer_hardware_address(void) {
    static char text[18];
    if(text[0] == '\0') {
        uint8_t mac[6] = {};
        if(esp_efuse_mac_get_default(mac) != ESP_OK ||
           biomap_format_mac(text, sizeof(text), mac) < 0) {
            return nullptr;
        }
    }
    return text;
}
