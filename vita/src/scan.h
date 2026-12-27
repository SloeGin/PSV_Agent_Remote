#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Looks for a QR code in a picture of brightnesses. Returns the length of its text in out
 * (NUL-terminated), or 0. Used by one thread; the memory stays until scan_free. */
int scan_gray(const uint8_t *gray, int w, int h, char *out, size_t cap);
void scan_free(void);
/* ABGR to brightness. */
void scan_to_gray(const uint32_t *abgr, uint8_t *gray, int n);
