#include <string.h>

#include "camscreen.h"
#include "test.h"

static Actions none(void) {
    Actions a;
    memset(&a, 0, sizeof a);
    return a;
}

static Actions r_press(void) { Actions a = none(); a.session_dir = 1; return a; }
static Actions cross(void) { Actions a = none(); a.confirm = true; return a; }
static Actions circle(void) { Actions a = none(); a.back = true; return a; }

static void t_cam_flow(void) {
    CamScreen c = {0};
    CHECK(c.state == CAM_CLOSED);
    CHECK(camscreen_open(&c, "sid1") == CA_START && c.state == CAM_LIVE);
    CHECK_STR(c.sid, "sid1");
    Actions a = r_press();
    CHECK(camscreen_input(&c, &a) == CA_FREEZE && c.state == CAM_FROZEN);
    CHECK(camscreen_input(&c, &a) == CA_RETAKE && c.state == CAM_LIVE);
    CHECK(camscreen_input(&c, &a) == CA_FREEZE);
    a = cross();
    CHECK(camscreen_input(&c, &a) == CA_USE && c.state == CAM_CLOSED);
}

static void t_cam_ignores_other_keys(void) {
    CamScreen c = {0};
    camscreen_open(&c, "s");
    Actions a = cross(); /* ✕ only uses a frozen photo */
    CHECK(camscreen_input(&c, &a) == CA_NONE && c.state == CAM_LIVE);
    a = none(); a.square = true;
    CHECK(camscreen_input(&c, &a) == CA_NONE);
    a = none(); a.session_dir = -1; /* L */
    CHECK(camscreen_input(&c, &a) == CA_NONE);
    a = none(); a.scroll_lines = 3; a.tap = true; a.toggle_mode = true;
    CHECK(camscreen_input(&c, &a) == CA_NONE && c.state == CAM_LIVE);
}

static void t_cam_cancel(void) {
    CamScreen c = {0};
    camscreen_open(&c, "s");
    Actions a = circle();
    CHECK(camscreen_input(&c, &a) == CA_CANCEL && c.state == CAM_CLOSED);
    camscreen_open(&c, "s");
    Actions r = r_press();
    camscreen_input(&c, &r);
    CHECK(camscreen_input(&c, &a) == CA_CANCEL && c.state == CAM_CLOSED);
}

static void t_cam_interrupt(void) {
    CamScreen c = {0};
    CHECK(camscreen_interrupt(&c) == CA_NONE);
    camscreen_open(&c, "s");
    CHECK(camscreen_interrupt(&c) == CA_CANCEL && c.state == CAM_CLOSED);
    camscreen_open(&c, "s");
    Actions r = r_press();
    camscreen_input(&c, &r);
    CHECK(camscreen_interrupt(&c) == CA_CANCEL && c.state == CAM_CLOSED);
}

static void t_cam_closed_ignores_input(void) {
    CamScreen c = {0};
    Actions a = r_press();
    CHECK(camscreen_input(&c, &a) == CA_NONE && c.state == CAM_CLOSED);
}

int main(void) {
    RUN(t_cam_flow);
    RUN(t_cam_ignores_other_keys);
    RUN(t_cam_cancel);
    RUN(t_cam_interrupt);
    RUN(t_cam_closed_ignores_input);
    return TEST_RESULT();
}
