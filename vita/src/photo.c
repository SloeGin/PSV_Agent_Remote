#include "photo.h"

#include <stdlib.h>

Photo *photo_new(uint8_t *jpeg, size_t len, uint32_t *thumb) {
    Photo *p = malloc(sizeof *p);
    if (!p) {
        free(jpeg);
        free(thumb);
        return NULL;
    }
    p->jpeg = jpeg;
    p->len = len;
    p->thumb = thumb;
    return p;
}

void photo_free(Photo *p) {
    if (!p) return;
    free(p->jpeg);
    free(p->thumb);
    free(p);
}

bool photo_encode_fit(const uint32_t *abgr, int w, int h, PhotoEncodeFn enc, void *ctx, uint8_t **out,
                      size_t *len) {
    static const int QUALITIES[] = {85, 70, 55, 40};
    *out = NULL;
    for (size_t i = 0; i < sizeof QUALITIES / sizeof QUALITIES[0]; i++) {
        uint8_t *buf = NULL;
        size_t n = 0;
        if (enc(ctx, abgr, w, h, QUALITIES[i], &buf, &n) != 0) {
            free(buf);
            return false;
        }
        if (n <= PHOTO_MAX_BYTES) {
            *out = buf;
            *len = n;
            return true;
        }
        free(buf);
    }
    return false;
}

void photo_thumb(const uint32_t *src, int sw, int sh, uint32_t *dst) {
    for (int ty = 0; ty < PHOTO_THUMB_H; ty++) {
        int y0 = ty * sh / PHOTO_THUMB_H, y1 = (ty + 1) * sh / PHOTO_THUMB_H;
        if (y1 <= y0) y1 = y0 + 1;
        for (int tx = 0; tx < PHOTO_THUMB_W; tx++) {
            int x0 = tx * sw / PHOTO_THUMB_W, x1 = (tx + 1) * sw / PHOTO_THUMB_W;
            if (x1 <= x0) x1 = x0 + 1;
            uint32_t sum[4] = {0, 0, 0, 0}, n = 0;
            for (int y = y0; y < y1; y++)
                for (int x = x0; x < x1; x++, n++) {
                    uint32_t p = src[y * sw + x];
                    for (int c = 0; c < 4; c++) sum[c] += (p >> (c * 8)) & 0xFF;
                }
            uint32_t v = 0;
            for (int c = 0; c < 4; c++) v |= (sum[c] / n) << (c * 8);
            dst[ty * PHOTO_THUMB_W + tx] = v;
        }
    }
}
