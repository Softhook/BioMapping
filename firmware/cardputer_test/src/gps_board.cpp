#include "gps_board.h"

#include <M5Cardputer.h>
#include <math.h>
#include <string.h>

// The pins match GPS_RX_PIN / GPS_TX_PIN in ../cardputer/src/gps_cardputer.cpp.
static const int GPS_RX_PIN = 15;  // ESP32 receives here ← M10Q TX
static const int GPS_TX_PIN = 13;  // ESP32 sends here    → M10Q RX

// The M10Q starts at 9600 baud, but the main firmware leaves it at 115200
// while it has power. Try each in turn until valid NMEA arrives. Sending a
// byte also wakes it if the main firmware left it in standby.
static const uint32_t GPS_BAUDS[2] = {9600, 115200};
static const uint32_t GPS_HUNT_MS  = 3000;
static const uint32_t GPS_LOST_MS  = 5000;
static const uint32_t GSV_STALE_MS = 3000;

// Satellites in view, from the GSV sentences. The M10Q sends a separate set
// of GSV messages per constellation AND per signal: signal 1 lists the
// satellites it hears (with their strength), signal 0 the ones it knows are
// up but can't hear. So each (constellation, signal) pair keeps its own slot.
// A set is committed when its last message arrives, so a half-received set
// is never counted.
static const int TALKERS = 6;
static const int SIGNALS = 16;  // NMEA 4.11 signal id, one hex digit
static const char* const TALKER_IDS[TALKERS] = {"GP", "GL", "GA", "GB", "GQ", "GN"};
static const int MAX_SV = 32;

struct Gsv {
    uint8_t  in_view = 0;
    uint8_t  n = 0, cno[MAX_SV];          // committed signal strengths (dB-Hz, > 0 only)
    uint8_t  tmp_n = 0, tmp_cno[MAX_SV];  // set being received
    uint32_t ms = 0;                      // when the set was committed
};

static GpsStatus gps;

static struct {
    int      baud_idx = 0;
    uint32_t phase_start_ms = 0;
    uint32_t last_good_ms = 0;
    char     line[100];
    size_t   len = 0;
    uint32_t bytes = 0, good = 0, bad = 0;  // this second
    Gsv      gsv[TALKERS][SIGNALS];
} st;

const GpsStatus& gps_status(void) {
    return gps;
}

static void set_baud(int idx) {
    st.baud_idx = idx;
    gps.baud = GPS_BAUDS[idx];
    Serial1.updateBaudRate(GPS_BAUDS[idx]);
    Serial1.write((uint8_t)0xFF);  // wake from standby
    st.phase_start_ms = millis();
    st.len = 0;
}

static int hexval(char c) {
    if(c >= '0' && c <= '9') return c - '0';
    if(c >= 'A' && c <= 'F') return c - 'A' + 10;
    if(c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
}

static bool nmea_checksum_ok(const char* s) {
    if(s[0] != '$') return false;
    uint8_t sum = 0;
    const char* p = s + 1;
    while(*p && *p != '*') sum ^= (uint8_t)*p++;
    if(*p != '*') return false;
    int hi = hexval(p[1]), lo = hexval(p[2]);
    return hi >= 0 && lo >= 0 && ((hi << 4) | lo) == sum;
}

// Splits a sentence into fields at ',' and '*' (the checksum becomes the
// last field). Returns the number of fields.
static int nmea_split(const char* s, char* buf, size_t buf_size, const char** field, int max_fields) {
    strncpy(buf, s, buf_size - 1);
    buf[buf_size - 1] = 0;
    int n = 0;
    char* p = buf;
    field[n++] = p;
    while(*p && n < max_fields) {
        if(*p == ',' || *p == '*') {
            *p = 0;
            field[n++] = p + 1;
        }
        p++;
    }
    return n;
}

// $xxGGA,time,lat,N,lon,E,fix,sats,hdop,...
static void parse_gga(const char* s) {
    char buf[100];
    const char* field[10];
    int n = nmea_split(s, buf, sizeof(buf), field, 10);
    if(n < 9) return;
    const char* t = field[1];
    if(strlen(t) >= 6) {
        snprintf(gps.utc, sizeof(gps.utc), "%.2s:%.2s:%.2s", t, t + 2, t + 4);
    }
    gps.fix  = *field[6] ? atoi(field[6]) : 0;
    gps.used = *field[7] ? atoi(field[7]) : 0;
    gps.hdop = *field[8] ? atof(field[8]) : NAN;
    if(gps.fix > 0 && gps.ttff_s == 0) gps.ttff_s = millis() / 1000 + 1;
}

// $xxRMC,time,status,lat,N,lon,E,speed,course,date,... The date and time,
// for the top of the test report. The module leaves them empty until it
// knows the time.
static void parse_rmc(const char* s) {
    char buf[100];
    const char* field[11];
    int n = nmea_split(s, buf, sizeof(buf), field, 11);
    if(n < 10) return;
    const char* t = field[1];
    const char* d = field[9];
    if(strlen(t) < 6 || strlen(d) != 6) return;
    snprintf(gps.date_time, sizeof(gps.date_time), "20%.2s-%.2s-%.2s %.2s:%.2s:%.2s", d + 4, d + 2, d, t, t + 2,
             t + 4);
    gps.date_time_ms = millis();
}

// $xxGSV,numMsg,msgNum,numSV,{svid,elev,az,cno}×(up to 4)[,signalId]*cs
static void parse_gsv(const char* s) {
    int t = -1;
    for(int i = 0; i < TALKERS; i++) {
        if(strncmp(s + 1, TALKER_IDS[i], 2) == 0) {
            t = i;
            break;
        }
    }
    if(t < 0) return;
    char buf[100];
    const char* field[24];
    int n = nmea_split(s, buf, sizeof(buf), field, 24);
    if(n < 5) return;
    int num_msg = atoi(field[1]), msg_num = atoi(field[2]);
    // With a signal id, the fields after the satellites are signal + checksum.
    int sig = 0;
    if((n - 5) % 4 == 1) {
        sig = hexval(field[n - 2][0]);
        if(sig < 0) return;
    }
    Gsv& g = st.gsv[t][sig];
    if(msg_num == 1) g.tmp_n = 0;
    int groups = (n - 5) / 4;  // works with or without the trailing signalId
    for(int i = 0; i < groups && i < 4; i++) {
        const char* cno = field[4 + 4 * i + 3];
        if(*cno && atoi(cno) > 0 && g.tmp_n < MAX_SV) g.tmp_cno[g.tmp_n++] = (uint8_t)atoi(cno);
    }
    if(msg_num == num_msg) {
        g.in_view = (uint8_t)atoi(field[3]);
        g.n = g.tmp_n;
        memcpy(g.cno, g.tmp_cno, g.tmp_n);
        g.ms = millis();
        gps.gsv_seen = true;
    }
}

// The main firmware turns GSV off, and the M10Q keeps that until it loses
// power. Turn it back on in RAM only (CFG-VALSET, layer RAM,
// CFG-MSGOUT-NMEA_ID_GSV_UART1 = 1), so the next power cycle undoes it.
static void enable_gsv(void) {
    uint8_t msg[] = {
        0xB5, 0x62, 0x06, 0x8A, 0x09, 0x00,   // UBX CFG-VALSET, 9-byte payload
        0x00, 0x01, 0x00, 0x00,               // version 0, layer RAM, reserved
        0xC5, 0x00, 0x91, 0x20, 0x01,         // key 0x209100C5 = 1
        0x00, 0x00};                          // checksum, filled in below
    uint8_t a = 0, b = 0;
    for(size_t i = 2; i < sizeof(msg) - 2; i++) {
        a += msg[i];
        b += a;
    }
    msg[sizeof(msg) - 2] = a;
    msg[sizeof(msg) - 1] = b;
    Serial1.write(msg, sizeof(msg));
}

// Watches the incoming bytes for the GPS's answer to a CFG-VALSET (class
// 0x06, id 0x8A): UBX-ACK-ACK (0x05 0x01) or UBX-ACK-NAK (0x05 0x00), with
// a 2-byte payload naming the message, then the checksum. Either answer
// means the GPS heard the command. These frames hold no '$' or newline, so
// the NMEA reader isn't upset by them.
static void watch_for_reply(uint8_t c) {
    static uint8_t f[10];
    memmove(f, f + 1, sizeof(f) - 1);
    f[sizeof(f) - 1] = c;
    if(f[0] != 0xB5 || f[1] != 0x62 || f[2] != 0x05 || f[3] > 0x01) return;
    if(f[4] != 0x02 || f[5] != 0x00 || f[6] != 0x06 || f[7] != 0x8A) return;
    uint8_t a = 0, b = 0;
    for(int i = 2; i < 8; i++) {
        a += f[i];
        b += a;
    }
    if(f[8] == a && f[9] == b) gps.replied = true;
}

static void take_line(void) {
    st.line[st.len] = 0;
    if(st.len < 6) return;
    if(!nmea_checksum_ok(st.line)) {
        st.bad++;
        return;
    }
    st.good++;
    st.last_good_ms = millis();
    if(!gps.locked) {
        // Each time the right speed is found. The GPS's answer to this also
        // shows it hears the Cardputer (watch_for_reply).
        enable_gsv();
        gps.locked_ms = millis();
    }
    gps.locked = true;
    gps.ever_locked = true;
    if(strncmp(st.line + 3, "GGA", 3) == 0) parse_gga(st.line);
    else if(strncmp(st.line + 3, "RMC", 3) == 0) parse_rmc(st.line);
    else if(strncmp(st.line + 3, "GSV", 3) == 0) parse_gsv(st.line);
}

void gps_begin(void) {
    gps.hdop = NAN;
    gps.top4_cno = NAN;
    // Held open for the whole run: a floating RX wire would wake a sleeping
    // M10Q (docs/cardputer_port.md, "Gotchas for the Cardputer code").
    Serial1.setRxBufferSize(2048);
    Serial1.begin(GPS_BAUDS[0], SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
    set_baud(0);
}

void gps_poll(void) {
    while(Serial1.available()) {
        char c = (char)Serial1.read();
        st.bytes++;
        watch_for_reply((uint8_t)c);
        if(c == '$') st.len = 0;
        if(c == '\r') continue;
        if(c == '\n') {
            take_line();
            st.len = 0;
        } else if(st.len < sizeof(st.line) - 1) {
            st.line[st.len++] = c;
        }
    }

    uint32_t now = millis();
    if(gps.locked && now - st.last_good_ms > GPS_LOST_MS) gps.locked = false;
    if(!gps.locked && now - st.phase_start_ms > GPS_HUNT_MS) set_baud(1 - st.baud_idx);
}

void gps_second(void) {
    gps.bytes_per_s = st.bytes;
    gps.good_per_s  = st.good;
    gps.bad_per_s   = st.bad;
    st.bytes = st.good = st.bad = 0;

    // No answer yet: say it again, in case the GPS was still waking when it
    // was first sent. It only turns GSV on in RAM, so repeating is harmless.
    if(gps.locked && !gps.replied) enable_gsv();

    // Sum the satellite picture over the constellations heard recently.
    uint8_t all[TALKERS * MAX_SV];
    int heard = 0, in_view = 0;
    uint32_t now = millis();
    for(int t = 0; t < TALKERS; t++) {
        for(int sg = 0; sg < SIGNALS; sg++) {
            const Gsv& g = st.gsv[t][sg];
            if(g.ms == 0 || now - g.ms > GSV_STALE_MS) continue;
            in_view += g.in_view;
            int room = (int)sizeof(all) - heard;
            int k = g.n < room ? g.n : room;
            memcpy(all + heard, g.cno, k);
            heard += k;
        }
    }
    gps.in_view = in_view;
    gps.heard = heard;
    // Best four by partial selection sort.
    int top = heard < 4 ? heard : 4;
    for(int i = 0; i < top; i++) {
        int m = i;
        for(int j = i + 1; j < heard; j++) {
            if(all[j] > all[m]) m = j;
        }
        uint8_t tmp = all[i];
        all[i] = all[m];
        all[m] = tmp;
    }
    gps.best_cno = heard ? all[0] : 0;
    gps.top4_cno = top == 4 ? (all[0] + all[1] + all[2] + all[3]) / 4.0f : NAN;
}
