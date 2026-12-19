#include <stdlib.h>
#include <string.h>

#include "photo.h"
#include "test.h"

typedef struct {
    int calls;
    int qualities[8];
    size_t sizes[101]; /* by quality */
    bool fail;
} FakeEnc;

static int fake_encode(void *ctx, const uint32_t *abgr, int w, int h, int quality, uint8_t **out, size_t *len) {
    (void)abgr; (void)w; (void)h;
    FakeEnc *f = ctx;
    f->qualities[f->calls++] = quality;
    if (f->fail) return -1;
    *len = f->sizes[quality];
    *out = malloc(*len);
    return 0;
}

static void t_fit_first_quality(void) {
    FakeEnc f = {0};
    f.sizes[85] = 50000;
    uint8_t *out = NULL;
    size_t len = 0;
    CHECK(photo_encode_fit(NULL, 640, 480, fake_encode, &f, &out, &len));
    CHECK(f.calls == 1 && f.qualities[0] == 85 && len == 50000 && out != NULL);
    free(out);
}

static void t_fit_steps_down(void) {
    FakeEnc f = {0};
    f.sizes[85] = 120000;
    f.sizes[70] = 120000;
    f.sizes[55] = 80000;
    uint8_t *out = NULL;
    size_t len = 0;
    CHECK(photo_encode_fit(NULL, 640, 480, fake_encode, &f, &out, &len)); /* rejected buffers freed (ASan) */
    CHECK(f.calls == 3 && f.qualities[1] == 70 && f.qualities[2] == 55 && len == 80000);
    free(out);
}

static void t_fit_gives_up(void) {
    FakeEnc f = {0};
    f.sizes[85] = f.sizes[70] = f.sizes[55] = f.sizes[40] = 100000;
    uint8_t *out = (uint8_t *)1;
    size_t len = 0;
    CHECK(!photo_encode_fit(NULL, 640, 480, fake_encode, &f, &out, &len));
    CHECK(f.calls == 4 && f.qualities[3] == 40 && out == NULL);
}

static void t_fit_encoder_fails(void) {
    FakeEnc f = {0};
    f.fail = true;
    uint8_t *out = NULL;
    size_t len = 0;
    CHECK(!photo_encode_fit(NULL, 640, 480, fake_encode, &f, &out, &len));
    CHECK(out == NULL);
}

static void t_thumb_solid(void) {
    uint32_t *src = malloc(640 * 480 * 4), *dst = malloc(PHOTO_THUMB_W * PHOTO_THUMB_H * 4);
    for (int i = 0; i < 640 * 480; i++) src[i] = 0xFF112233;
    photo_thumb(src, 640, 480, dst);
    bool all = true;
    for (int i = 0; i < PHOTO_THUMB_W * PHOTO_THUMB_H; i++) all = all && dst[i] == 0xFF112233;
    CHECK(all);
    free(src);
    free(dst);
}

static void t_thumb_keeps_layout(void) {
    /* left half black, right half white: the thumbnail keeps that split */
    uint32_t *src = malloc(640 * 480 * 4), *dst = malloc(PHOTO_THUMB_W * PHOTO_THUMB_H * 4);
    for (int y = 0; y < 480; y++)
        for (int x = 0; x < 640; x++) src[y * 640 + x] = x < 320 ? 0xFF000000 : 0xFFFFFFFF;
    photo_thumb(src, 640, 480, dst);
    CHECK(dst[0] == 0xFF000000 && dst[PHOTO_THUMB_W - 1] == 0xFFFFFFFF);
    CHECK(dst[(PHOTO_THUMB_H - 1) * PHOTO_THUMB_W + 10] == 0xFF000000);
    free(src);
    free(dst);
}

int main(void) {
    RUN(t_fit_first_quality);
    RUN(t_fit_steps_down);
    RUN(t_fit_gives_up);
    RUN(t_fit_encoder_fails);
    RUN(t_thumb_solid);
    RUN(t_thumb_keeps_layout);
    return TEST_RESULT();
}
