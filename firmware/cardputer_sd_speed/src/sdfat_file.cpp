#ifdef WITH_SDFAT

#include "sdfat_file.h"

#include <SPI.h>
#include <SdFat.h>

static SdFs sd;
static FsFile file;

bool sdfat_start(int cs_pin) {
    return sd.begin(SdSpiConfig(cs_pin, DEDICATED_SPI | USER_SPI_BEGIN, SD_SCK_MHZ(20), &SPI));
}

bool sdfat_create(const char* path, uint32_t reserve) {
    sd.remove(path);
    return file.open(path, O_RDWR | O_CREAT | O_EXCL) && file.preAllocate(reserve);
}

bool sdfat_write(const void* data, size_t len) {
    return file.write(data, len) == len;
}

bool sdfat_sync(void) {
    return file.sync();
}

bool sdfat_finish(uint32_t len) {
    return file.truncate() && file.sync() && file.fileSize() == len && file.seekSet(0);
}

int sdfat_read(void* data, size_t len) {
    return file.read(data, len);
}

bool sdfat_delete(const char* path) {
    file.close();
    return sd.remove(path);
}

#endif
