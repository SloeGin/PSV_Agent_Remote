#pragma once

/* The camera screen: a live preview, then the frozen shot to use or retake.
 * R shoots and retakes, ✕ uses the frozen photo, ○ cancels; nothing else does
 * anything here. Pure logic: main.c drives the camera from the actions. */

#include "input.h"

typedef enum { CAM_CLOSED, CAM_LIVE, CAM_FROZEN } CamState;
typedef enum { CA_NONE, CA_START, CA_FREEZE, CA_RETAKE, CA_USE, CA_CANCEL } CamAction;

typedef struct {
    CamState state;
    char sid[64]; /* the session the photo is for */
} CamScreen;

CamAction camscreen_open(CamScreen *c, const char *sid);
CamAction camscreen_input(CamScreen *c, const Actions *a);
/* A decision, a suspend, or the session going away: close without a photo. */
CamAction camscreen_interrupt(CamScreen *c);
