#pragma once

#include <stddef.h>

#include "model.h"
#include "reply.h"

#define PROTOCOL_MAX_PAYLOAD 131072

typedef enum { TOPIC_OTHER, TOPIC_STATUS, TOPIC_REQUEST, TOPIC_TURN, TOPIC_REPLY_STATE, TOPIC_VOICE } TopicKind;

TopicKind protocol_parse_topic(const char *topic, char sid[64], char rid[24]);

bool protocol_parse_status(const char *json, size_t len, StatusMsg *out);

/* On success out->body is malloc'd and owned by the caller. On failure nothing
 * is left allocated and out->body is NULL. */
bool protocol_parse_request(const char *json, size_t len, Request *out);

#define TOPIC_PSV_ONLINE "claude/psv/online"

/* True for a retained "offline" on our presence topic. A stale will from an
 * earlier connection can land after we came online, so we must re-assert. */
bool protocol_is_offline_flag(const char *topic, const uint8_t *payload, size_t len);

/* items is calloc'd (free with turn_free); unknown kinds are skipped. */
/* ts (may be NULL) gets the sender's Unix time, 0 when absent. */
bool protocol_parse_turn(const char *json, size_t len, TurnItem **items, int *n, int64_t *ts);

/* Response builders. Each returns the length written, or -1 if it does not fit. */
int protocol_build_approval(const char *rid, const char *choice, const char *note, char *out, size_t cap);
int protocol_build_answers(const Request *r, char *out, size_t cap);
int protocol_build_mac(const char *rid, char *out, size_t cap);
int protocol_build_response(const char *rid, const char *choice, char *out, size_t cap);

/* A reply to a session: {"id","kind","text"}; text only for RK_TEXT. */
/* photo: JPEG bytes sent base64 in a "photo" field (RK_TEXT only), or NULL. */
int protocol_build_reply(const char *id, ReplyKind kind, const char *text, const uint8_t *photo, size_t photo_len,
                         char *out, size_t cap);
/* The listener's {"id","state"} on claude/session/<sid>/reply_state. */
bool protocol_parse_reply_state(const char *json, size_t len, char id[24], char state[16]);

/* Voice replies. Audio goes to claude/voice/<vid>/<seq>, closed by
 * claude/voice/<vid>/end carrying {"sid","chunks","ms"} or {"sid","cancel":true}. */
#define TOPIC_TRANSCRIBERS "claude/transcriber/+"
int protocol_build_voice_end(const char *sid, int chunks, int ms, bool cancel, char *out, size_t cap);
/* The transcriber's {"id","text"} or {"id","error"} on claude/session/<sid>/voice. */
bool protocol_parse_voice(const char *json, size_t len, char id[24], char *text, size_t cap, bool *is_error);
/* claude/transcriber/<host>: a computer that can transcribe (empty payload: gone). */
bool protocol_transcriber_topic(const char *topic, char host[64]);
