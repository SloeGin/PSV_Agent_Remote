#pragma once

/* A photo from the camera: the JPEG that is sent, and a small thumbnail for the
 * reply drawer. Leaf header: reply.h includes it. */

#include <stdbool.h>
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

/* Encodes w x h ABGR pixels as JPEG at quality (1-100) into a malloc'd *out.
 * Returns 0 on success. */
typedef int (*PhotoEncodeFn)(void *ctx, const uint32_t *abgr, int w, int h, int quality, uint8_t **out,
                             size_t *len);

/* Encodes at falling quality until the JPEG fits PHOTO_MAX_BYTES. False (and
 * *out NULL) when even the lowest quality is too big or the encoder fails. */
bool photo_encode_fit(const uint32_t *abgr, int w, int h, PhotoEncodeFn enc, void *ctx, uint8_t **out,
                      size_t *len);

/* Box-averages sw x sh ABGR pixels down to PHOTO_THUMB_W x PHOTO_THUMB_H into dst. */
void photo_thumb(const uint32_t *src, int sw, int sh, uint32_t *dst);
