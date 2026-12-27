#!/bin/sh
# mbed TLS for the tests on this computer: the version the VitaSDK has, fetched by its checksum and built once in build/ (not in git).
set -eu
cd "$(dirname "$0")"
V=3.6.5
SUM=4a11f1777bb95bf4ad96721cac945a26e04bf19f57d905f241fe77ebeddf46d8
[ -f build/mbedtls-$V/library/libmbedtls.a ] && exit 0
mkdir -p build
curl -fsSL -o build/mbedtls.tar.bz2 "https://github.com/Mbed-TLS/mbedtls/releases/download/mbedtls-$V/mbedtls-$V.tar.bz2"
got=$( (shasum -a 256 build/mbedtls.tar.bz2 2>/dev/null || sha256sum build/mbedtls.tar.bz2) | cut -c1-64)
[ "$got" = "$SUM" ] || { echo "mbedtls-$V.tar.bz2 is not the published file: $got" >&2; exit 1; }
tar -xjf build/mbedtls.tar.bz2 -C build
make -s -C build/mbedtls-$V/library -j4 libmbedcrypto.a libmbedx509.a libmbedtls.a
