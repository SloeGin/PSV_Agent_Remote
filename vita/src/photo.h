#pragma once

/* A photo from the camera: the JPEG that is sent, and a small thumbnail for the
 * reply drawer. Leaf header: reply.h includes it. */

#include <stddef.h>
#include <stdint.h>

#define PHOTO_MAX_BYTES 92160 /* 90 KiB: base64 plus the text stays under the 128 KiB payload */
#define PHOTO_THUMB_W 128
#define PHOTO_THUMB_H 96

typedef struct {
    uint8_t *jpeg;
    size_t len;
    uint32_t *thumb; /* PHOTO_THUMB_W x PHOTO_THUMB_H ABGR, or NULL */
} Photo;

/* Takes ownership of jpeg and thumb (both malloc'd). NULL if out of memory, after freeing them. */
Photo *photo_new(uint8_t *jpeg, size_t len, uint32_t *thumb);
void photo_free(Photo *p); /* NULL-safe */
