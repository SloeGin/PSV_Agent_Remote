#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/scan.h"
#include "test.h"

#define W 640
#define H 480

/* The code as a camera sees it on a screen: side pixels wide, turned, blurred, with a slope of light. */
static void draw(const char *bits, int n, double side, double degrees, int blur, uint8_t *out) {
    static float a[W * H], b[W * H];
    double r = degrees * M_PI / 180, c = cos(r), s = sin(r), cell = side / n;
    for (int y = 0; y < H; y++)
        for (int x = 0; x < W; x++) {
            double dx = x - W / 2.0, dy = y - H / 2.0, u = (dx * c + dy * s) / cell + n / 2.0, v = (dy * c - dx * s) / cell + n / 2.0;
            int i = (int)floor(u), j = (int)floor(v);
            bool paper = i >= -4 && j >= -4 && i < n + 4 && j < n + 4, dark = i >= 0 && j >= 0 && i < n && j < n && bits[j * n + i] == '1';
            a[y * W + x] = (paper ? dark ? 45.f : 215.f : 90.f) * (0.8f + 0.2f * (float)x / W);
        }
    for (int k = 0; k < blur; k++) {
        for (int y = 1; y < H - 1; y++)
            for (int x = 1; x < W - 1; x++) {
                float t = 0;
                for (int j = -1; j <= 1; j++)
                    for (int i = -1; i <= 1; i++) t += a[(y + j) * W + x + i];
                b[y * W + x] = t / 9;
            }
        memcpy(a, b, sizeof a);
    }
    unsigned seed = 1;
    for (int i = 0; i < W * H; i++) {
        seed = seed * 1103515245 + 12345;
        float v = a[i] + (float)(seed >> 16 & 15) - 8;
        out[i] = (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v);
    }
}

int main(void) {
    static uint8_t gray[W * H];
    static char text[2048], got[2048], bits[40000];
    FILE *f = fopen("qr-codes.txt", "r");
    CHECK(f != NULL);
    int n, count = 0;
    while (f && fscanf(f, "%2047s %d %39999s", text, &n, bits) == 3) {
        const struct { double side, turn; int blur; } how[] = {{400, 0, 0}, {330, 20, 0}, {350, -20, 1}, {400, 90, 1}, {300, 3, 0}};
        for (size_t i = 0; i < sizeof how / sizeof *how; i++) {
            int len = 0;
            for (int k = 0; k < 3 && !len; k++) { /* a hand moves a little from one picture to the next */
                draw(bits, n, how[i].side + 3 * k, how[i].turn + k, how[i].blur, gray);
                len = scan_gray(gray, W, H, got, sizeof got);
            }
            if (len != (int)strlen(text) || strcmp(got, text)) {
                fprintf(stderr, "code %d (%d modules), %g px turned by %g, blur %d: %d\n", count, n, how[i].side, how[i].turn, how[i].blur, len);
                test_failures++;
            }
        }
        CHECK(scan_gray(gray, W, H, got, 8) == 0 || strlen(text) < 8); /* no room: nothing, not a part */
        count++;
    }
    CHECK(count == 4);
    memset(gray, 128, sizeof gray);
    CHECK(scan_gray(gray, W, H, got, sizeof got) == 0);
    const uint32_t px[2] = {0xFFFFFFFF, 0xFF000000};
    uint8_t g[2];
    scan_to_gray(px, g, 2);
    CHECK(g[0] >= 254 && g[1] == 0);
    scan_free();
    if (f) fclose(f);
    return TEST_RESULT();
}
