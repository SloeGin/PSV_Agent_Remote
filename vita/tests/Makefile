# Host tests for the platform-independent parts of the Vita app.
#   make -C vita/tests            build and run every test_*.c
#   make -C vita/tests mqtt_smoke build the broker smoke test (run it by hand)

CC ?= cc
SAN = -fsanitize=address,undefined
INCLUDES = -I../src -I../third_party/cJSON -I../third_party/MQTTPacket
CFLAGS = -std=c11 -Wall -Wextra -Werror -g $(SAN) $(INCLUDES)
# Vendored code is compiled as-is, without -Werror.
VENDOR_CFLAGS = -std=c11 -g -w $(SAN) $(INCLUDES)
LDFLAGS = $(SAN)

PURE = util config protocol model textlayout input view outbox reconnect sessionlist markdown psk reply screen voicebuf photo camscreen
SRCS = $(wildcard $(addprefix ../src/,$(addsuffix .c,$(PURE))))
VENDOR_OBJS = cJSON.o
MQTT_SRCS = ../src/mqtt_client.c ../src/util.c ../src/psk.c
MQTT_VENDOR = $(wildcard ../third_party/MQTTPacket/*.c)

# What needs mbed TLS: the version of the VitaSDK, built once for this computer.
MBED = build/mbedtls-3.6.5
MBED_LIBS = $(MBED)/library/libmbedtls.a $(MBED)/library/libmbedx509.a $(MBED)/library/libmbedcrypto.a
SEALED = seal line target pairs links tlscheck handshake
SEALED_SRCS = $(wildcard $(addprefix ../src/,$(addsuffix .c,$(SEALED)))) ../src/psk.c ../src/util.c
SEALED_TESTS = test_line test_pairs test_tlscheck test_links test_pairing

TESTS = $(basename $(wildcard test_*.c))

all: $(TESTS)
	@set -e; for t in $(TESTS); do ./$$t; done; python3 glyphs.py; echo "ALL PASS"

cJSON.o: ../third_party/cJSON/cJSON.c
	$(CC) $(VENDOR_CFLAGS) -c -o $@ $<

mqttpacket.a: $(MQTT_VENDOR)
	rm -f $@ && for f in $(MQTT_VENDOR); do $(CC) $(VENDOR_CFLAGS) -c -o $$(basename $$f .c).o $$f; done
	ar rcs $@ $(notdir $(MQTT_VENDOR:.c=.o))

$(MBED_LIBS):
	./mbedtls.sh

$(SEALED_TESTS): %: %.c $(SEALED_SRCS) $(VENDOR_OBJS) $(MBED_LIBS) test.h
	$(CC) $(CFLAGS) -I$(MBED)/include -o $@ $< $(SEALED_SRCS) $(VENDOR_OBJS) $(MBED_LIBS) $(LDFLAGS)

QUIRC = ../third_party/quirc
quirc.a: $(wildcard $(QUIRC)/*.c)
	for f in decode identify quirc version_db; do $(CC) $(VENDOR_CFLAGS) -O2 -DQUIRC_FLOAT_TYPE=float -DQUIRC_USE_TGMATH -c -o quirc_$$f.o $(QUIRC)/$$f.c; done
	ar rcs $@ quirc_decode.o quirc_identify.o quirc_quirc.o quirc_version_db.o

test_scan: test_scan.c ../src/scan.c quirc.a qr-codes.txt test.h
	$(CC) $(CFLAGS) -O1 -I$(QUIRC) -o $@ $< ../src/scan.c quirc.a $(LDFLAGS) -lm

test_%: test_%.c $(SRCS) $(VENDOR_OBJS) test.h
	$(CC) $(CFLAGS) -o $@ $< $(SRCS) $(VENDOR_OBJS) $(LDFLAGS)

# Settings know the paired computers.
WITH_PAIRS = ../src/settings.c $(SRCS) $(filter-out $(SRCS),$(SEALED_SRCS)) $(VENDOR_OBJS)
test_settings: test_settings.c $(WITH_PAIRS) $(MBED_LIBS) test.h
	$(CC) $(CFLAGS) -I$(MBED)/include -o $@ $< $(WITH_PAIRS) $(MBED_LIBS) $(LDFLAGS)

test_ui: test_ui.c ../src/ui.c $(WITH_PAIRS) $(MBED_LIBS) test.h stubs/vita2d.h
	$(CC) $(CFLAGS) -Wno-unused-parameter -Istubs -I$(MBED)/include -o $@ test_ui.c ../src/ui.c $(WITH_PAIRS) $(MBED_LIBS) $(LDFLAGS) -lm

test_mqtt: test_mqtt.c $(MQTT_SRCS) mqttpacket.a test.h
	$(CC) $(CFLAGS) -o $@ $< $(MQTT_SRCS) mqttpacket.a $(LDFLAGS)

# The app's network code as a program for this computer: hub/test/vita-chain.test.js of the office
# speaks with it (AGENT_REMOTE_VITA_HOST=<this file>).
HOST_SRCS = remote_host.c plat_host.c ../src/net.c ../src/mqtt_client.c ../src/outbox.c ../src/reconnect.c \
	../src/config.c ../src/protocol.c ../src/photo.c ../src/model.c ../src/reply.c ../src/pairing.c ../src/scan.c $(SEALED_SRCS)
remote_host: $(HOST_SRCS) $(wildcard ../src/*.h) $(VENDOR_OBJS) mqttpacket.a quirc.a $(MBED_LIBS)
	$(CC) $(CFLAGS) -DMQTT_TLS -I$(MBED)/include -I$(QUIRC) -o $@ $(HOST_SRCS) $(VENDOR_OBJS) mqttpacket.a quirc.a $(MBED_LIBS) $(LDFLAGS) -lpthread -lm

mqtt_smoke: mqtt_smoke.c $(MQTT_SRCS) mqttpacket.a
	$(CC) $(CFLAGS) -o $@ $< $(MQTT_SRCS) mqttpacket.a $(LDFLAGS)

clean:
	rm -rf $(TESTS) mqtt_smoke remote_host *.o *.a *.dSYM

.PHONY: all clean
