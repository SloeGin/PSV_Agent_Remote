#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* The back camera, 640x480 ABGR. Open only while the camera screen shows. */
#define CAMERA_W 640
#define CAMERA_H 480

bool camera_start(void);
/* The live frame (updated as the camera delivers), or NULL before the first one. */
const uint32_t *camera_frame(void);
/* Copies the live frame into the frozen buffer; NULL if there is no frame yet. */
const uint32_t *camera_freeze(void);
void camera_stop(void);

/* A PhotoEncodeFn: JPEG from ABGR pixels with libjpeg. */
int camera_jpeg(void *ctx, const uint32_t *abgr, int w, int h, int quality, uint8_t **out, size_t *len);
