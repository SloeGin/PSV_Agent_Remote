#include "scan.h"

#include <string.h>

#include "quirc.h"

static struct quirc *g_q;

int scan_gray(const uint8_t *gray, int w, int h, char *out, size_t cap) {
    static struct quirc_code code; /* too large for a thread's stack */
    static struct quirc_data data;
    if (!g_q && !(g_q = quirc_new())) return 0;
    int qw = 0, qh = 0;
    quirc_begin(g_q, &qw, &qh);
    if (qw != w || qh != h) {
        if (quirc_resize(g_q, w, h) < 0) {
            scan_free();
            return 0;
        }
    }
    uint8_t *buf = quirc_begin(g_q, NULL, NULL);
    memcpy(buf, gray, (size_t)w * (size_t)h);
    quirc_end(g_q);
    for (int i = 0; i < quirc_count(g_q); i++) {
        static const int STEPS[] = {0, -1, 2, -3, 4}; /* the size as measured, one less, one more, two less, two more */
        bool read = false;
        for (size_t k = 0; !read && k < sizeof STEPS / sizeof *STEPS; k++) {
            if (STEPS[k] && quirc_try_size(g_q, i, STEPS[k]) < 0) continue;
            quirc_extract(g_q, i, &code);
            read = quirc_decode(&code, &data) == QUIRC_SUCCESS;
        }
        if (!read) continue;
        size_t n = (size_t)data.payload_len;
        if (n == 0 || n >= cap || memchr(data.payload, 0, n)) continue;
        memcpy(out, data.payload, n);
        out[n] = 0;
        return (int)n;
    }
    return 0;
}

void scan_free(void) {
    if (g_q) quirc_destroy(g_q);
    g_q = NULL;
}

void scan_to_gray(const uint32_t *abgr, uint8_t *gray, int n) {
    for (int i = 0; i < n; i++) {
        uint32_t p = abgr[i];
        gray[i] = (uint8_t)(((p & 0xFF) * 77 + (p >> 8 & 0xFF) * 150 + (p >> 16 & 0xFF) * 29) >> 8);
    }
}
