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
