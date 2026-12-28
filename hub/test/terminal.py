"""Runs a program in a terminal of its own. In: a JSON list of [wait for this text, send this], null for closing the terminal; out: what the terminal showed, and the exit code.
usage: terminal.py '<steps>' program args..."""
import json, os, pty, select, sys, time

steps, argv = json.loads(sys.argv[1]), sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
seen, start, end = "", 0, time.time() + 25
while time.time() < end:
    if steps and steps[0][0] in seen[start:]:
        start = len(seen)
        time.sleep(0.1)
        text = steps.pop(0)[1]
        if text is None:
            break
        os.write(fd, text.encode())
    if select.select([fd], [], [], 0.05)[0]:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        seen += data.decode("utf-8", "replace")
try:
    os.close(fd)  # the terminal is gone: a program that still runs hears of it
except OSError:
    pass
for _ in range(100):
    done, how = os.waitpid(pid, os.WNOHANG)
    if done:
        break
    time.sleep(0.05)
else:
    os.kill(pid, 9)
    os.waitpid(pid, 0)
    how = -1
print(json.dumps({"seen": seen, "code": how if how < 0 else os.waitstatus_to_exitcode(how), "left": len(steps)}))
