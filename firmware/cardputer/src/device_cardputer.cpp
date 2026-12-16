#include "device_cardputer.h"

#include <esp_mac.h>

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
