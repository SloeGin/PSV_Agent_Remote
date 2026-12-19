#include "camera.h"

#include <psp2/camera.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <jpeglib.h>

#include "gfx.h"

static uint32_t *g_live, *g_frozen; /* texture-backed: the UI draws them without a copy */
static bool g_on, g_have_frame;

bool camera_start(void) {
    if (g_on) return true;
    g_live = gfx_pixels_alloc(CAMERA_W, CAMERA_H);
    g_frozen = gfx_pixels_alloc(CAMERA_W, CAMERA_H);
    if (!g_live || !g_frozen) {
        camera_stop();
        return false;
    }
    SceCameraInfo info;
    memset(&info, 0, sizeof info);
    info.size = sizeof info;
    info.priority = SCE_CAMERA_PRIORITY_SHARE;
    info.format = SCE_CAMERA_FORMAT_ABGR;
    info.resolution = SCE_CAMERA_RESOLUTION_640_480;
    info.framerate = SCE_CAMERA_FRAMERATE_30_FPS;
    info.sizeIBase = CAMERA_W * CAMERA_H * 4;
    info.pIBase = g_live;
    info.pitch = 0;
    info.buffer = 0;
    if (sceCameraOpen(SCE_CAMERA_DEVICE_BACK, &info) < 0) {
        camera_stop();
        return false;
    }
    if (sceCameraStart(SCE_CAMERA_DEVICE_BACK) < 0) {
        sceCameraClose(SCE_CAMERA_DEVICE_BACK);
        camera_stop();
        return false;
    }
    g_on = true;
    g_have_frame = false;
    return true;
}

const uint32_t *camera_frame(void) {
    if (!g_on) return NULL;
    if (sceCameraIsActive(SCE_CAMERA_DEVICE_BACK) > 0) {
        SceCameraRead read;
        memset(&read, 0, sizeof read);
        read.size = sizeof read;
        read.mode = 0; /* don't wait for a new frame */
        if (sceCameraRead(SCE_CAMERA_DEVICE_BACK, &read) >= 0 && read.frame > 0) g_have_frame = true;
    }
    return g_have_frame ? g_live : NULL;
}

const uint32_t *camera_freeze(void) {
    if (!g_on || !g_have_frame) return NULL;
    memcpy(g_frozen, g_live, CAMERA_W * CAMERA_H * 4);
    return g_frozen;
}

void camera_stop(void) {
    if (g_on) {
        sceCameraStop(SCE_CAMERA_DEVICE_BACK);
        sceCameraClose(SCE_CAMERA_DEVICE_BACK);
    }
    g_on = false;
    g_have_frame = false;
    gfx_pixels_free(g_live);
    gfx_pixels_free(g_frozen);
    g_live = g_frozen = NULL;
}

/* libjpeg's default error handler exits the app; out of memory must only fail the encode. */
typedef struct {
    struct jpeg_error_mgr pub;
    jmp_buf jump;
} JpegErr;

static void jpeg_fail(j_common_ptr c) { longjmp(((JpegErr *)c->err)->jump, 1); }

int camera_jpeg(void *ctx, const uint32_t *abgr, int w, int h, int quality, uint8_t **out, size_t *len) {
    (void)ctx;
    struct jpeg_compress_struct c;
    JpegErr err;
    unsigned char *volatile buf = NULL;
    unsigned long n = 0;
    *out = NULL;
    c.err = jpeg_std_error(&err.pub);
    err.pub.error_exit = jpeg_fail;
    if (setjmp(err.jump)) {
        jpeg_destroy_compress(&c);
        free(buf);
        return -1;
    }
    jpeg_create_compress(&c);
    jpeg_mem_dest(&c, (unsigned char **)&buf, &n);
    c.image_width = (JDIMENSION)w;
    c.image_height = (JDIMENSION)h;
    c.input_components = 4;
    c.in_color_space = JCS_EXT_RGBA; /* ABGR words are R, G, B, A in memory */
    jpeg_set_defaults(&c);
    jpeg_set_quality(&c, quality, TRUE);
    jpeg_start_compress(&c, TRUE);
    while (c.next_scanline < c.image_height) {
        JSAMPROW row = (JSAMPROW)(abgr + (size_t)c.next_scanline * (size_t)w);
        jpeg_write_scanlines(&c, &row, 1);
    }
    jpeg_finish_compress(&c);
    jpeg_destroy_compress(&c);
    *out = buf; /* malloc'd by libjpeg; the caller frees it */
    *len = n;
    return buf ? 0 : -1;
}
