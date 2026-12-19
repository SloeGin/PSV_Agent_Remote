#include "camscreen.h"

#include <stdio.h>

CamAction camscreen_open(CamScreen *c, const char *sid) {
    snprintf(c->sid, sizeof c->sid, "%s", sid);
    c->state = CAM_LIVE;
    return CA_START;
}

CamAction camscreen_input(CamScreen *c, const Actions *a) {
    if (c->state == CAM_CLOSED) return CA_NONE;
    if (a->back) {
        c->state = CAM_CLOSED;
        return CA_CANCEL;
    }
    if (a->session_dir > 0) { /* R */
        bool live = c->state == CAM_LIVE;
        c->state = live ? CAM_FROZEN : CAM_LIVE;
        return live ? CA_FREEZE : CA_RETAKE;
    }
    if (a->confirm && c->state == CAM_FROZEN) {
        c->state = CAM_CLOSED;
        return CA_USE;
    }
    return CA_NONE;
}

CamAction camscreen_interrupt(CamScreen *c) {
    if (c->state == CAM_CLOSED) return CA_NONE;
    c->state = CAM_CLOSED;
    return CA_CANCEL;
}
