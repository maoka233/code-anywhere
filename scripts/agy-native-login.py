#!/usr/bin/env python3
"""Authentication-only terminal for the official agy interactive login.

No credential contents are read, copied or modified. agy owns OAuth, PKCE and
its ordinary runtime credential store. No shell or agent prompt is accepted.
stdout exposes just the validated login URL, then a save receipt/error. The
host still requires independent native models + quota checks before routing.
"""
import errno
import fcntl
import os
import pty
import re
import select
import signal
import stat
import struct
import subprocess
import sys
import termios
import time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

CSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]')
OSC = re.compile(r'\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)')
STOP = False


def stop_signal(_signum, _frame):
    global STOP
    STOP = True


def clean(text):
    return CSI.sub('', OSC.sub('', text))


def auth_url(text):
    for match in re.finditer(r'https://accounts\.google\.com/[^\s\x00-\x1f<>"\']+(?=[\s\x00-\x1f<>"\'])', text):
        value = match.group(0)
        try:
            u = urlparse(value)
            q = parse_qs(u.query)
            fields = ('client_id', 'state', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'response_type')
            if u.netloc != 'accounts.google.com' or u.path not in ('/o/oauth2/auth', '/o/oauth2/v2/auth'):
                continue
            if any(len(q.get(k, [])) != 1 for k in fields):
                continue
            if q['response_type'][0] != 'code' or q['code_challenge_method'][0] != 'S256':
                continue
            target = urlparse(q['redirect_uri'][0])
            if target.scheme != 'https' or target.netloc != 'antigravity.google' or target.path != '/oauth-callback':
                continue
            if any(re.search(r'[\x00-\x1f\x7f]', v) for values in q.values() for v in values):
                continue
            return value
        except ValueError:
            continue
    return None


def native_file_info(home):
    # Metadata only; a symbolic link is not proof of a saved native credential.
    try:
        s = (home / '.gemini/antigravity-cli/antigravity-oauth-token').lstat()
        if stat.S_ISREG(s.st_mode) and s.st_size > 0:
            return (s.st_ino, s.st_size, s.st_mtime_ns)
    except FileNotFoundError:
        pass
    return None


def error_text(text, code):
    text = clean(text)
    if code:
        text = text.replace(code, '[hidden]')
    text = re.sub(r'https?://[^\s<>"\']+', '[URL]', text)
    text = re.sub(r'(?:ya29\.[\w.-]+|1//[\w.-]+|4/[\w.~+/=-]+)', '[hidden]', text)
    text = re.sub(r'[A-Za-z0-9_+/.=-]{48,}', '[hidden]', text)
    text = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', '', text)
    lines = [line.strip() for line in text.splitlines() if re.search(r'failed|error|invalid|denied|timeout|timed out', line, re.I)]
    return '\n'.join(lines[-3:])[-1000:]


def main():
    if len(sys.argv) != 2:
        print('Native auth worker requires exactly one installed agy executable.', file=sys.stderr)
        return 2
    home = Path(os.environ['HOME'])
    for directory in (home, home / '.gemini', home / '.gemini/antigravity-cli'):
        try:
            info = directory.lstat()
        except FileNotFoundError:
            continue
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
            print('Unsafe authentication directory; refusing login.', file=sys.stderr)
            return 2
    try:
        (home / '.gemini/antigravity-cli/antigravity-oauth-token').lstat()
    except FileNotFoundError:
        pass
    else:
        print('Native credentials already exist; refused to overwrite via a fresh login.', file=sys.stderr)
        return 2
    env = os.environ.copy()
    for key in ('AGY_CLI_CDE_AUTH_ACTION', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'JETSKI_OAUTH_TOKEN', 'AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS'):
        env.pop(key, None)
    env.update(TERM='xterm-256color', NO_COLOR='1', AGY_CLI_HIDE_LOGO='1', SSH_CONNECTION='pi-anywhere-native-login')
    master, slave = pty.openpty()
    # The full Google URL must not wrap within a terminal-rendered text box.
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 4096, 0, 0))
    attrs = termios.tcgetattr(slave)
    attrs[3] &= ~termios.ECHO
    termios.tcsetattr(slave, termios.TCSANOW, attrs)
    parent = os.getppid()
    child = subprocess.Popen([sys.argv[1]], cwd=home, env=env, stdin=slave, stdout=slave, stderr=slave, close_fds=True)
    os.close(slave)
    signal.signal(signal.SIGTERM, stop_signal)
    signal.signal(signal.SIGINT, stop_signal)
    raw = b''
    incoming = b''
    chosen = False
    url = None
    ready = False
    code = ''
    submitted = False
    last_file = None
    stable_since = 0.0
    deadline = time.monotonic() + 20 * 60
    stdin_open = True
    try:
        while not STOP and time.monotonic() < deadline and os.getppid() == parent:
            streams = [master] + ([sys.stdin.fileno()] if stdin_open else [])
            readable, _, _ = select.select(streams, [], [], 0.05)
            if master in readable:
                try:
                    chunk = os.read(master, 65536)
                except OSError as exc:
                    if exc.errno != errno.EIO:
                        raise
                    chunk = b''
                raw = (raw + chunk)[-262144:]
                text = clean(raw.decode('utf8', 'replace'))
                if not chosen and 'Select login method' in text and 'Google OAuth' in text:
                    os.write(master, b'\r')
                    chosen = True
                    raw = b''
                if not url:
                    url = auth_url(text)
                    if url:
                        # URL is short-lived process output, never written to a log.
                        print(url, flush=True)
                if url and re.search(r'authorization code|paste.{0,80}code|Enter the authorization code', text, re.I):
                    ready = True
                if submitted and re.search(r'Authentication failed|Authorization failed|invalid_grant|access_denied|failed to exchange', text, re.I):
                    print(error_text(text, code) or 'Native authentication failed.', file=sys.stderr, flush=True)
                    return 1
            if stdin_open and sys.stdin.fileno() in readable:
                part = os.read(sys.stdin.fileno(), 8193)
                if not part:
                    stdin_open = False
                    if not submitted:
                        return 130
                incoming += part
                if len(incoming) > 8193:
                    print('Authorization input exceeds its size limit.', file=sys.stderr)
                    return 2
                if b'\n' in incoming:
                    if submitted:
                        print('Authorization code was already submitted; not replayed.', file=sys.stderr)
                        return 2
                    line, extra = incoming.split(b'\n', 1)
                    if extra.strip() or not url or not ready:
                        print('Native authorization input is not ready; no code was submitted.', file=sys.stderr)
                        return 2
                    code = line.decode('ascii', 'strict').strip()
                    if not re.fullmatch(r'[A-Za-z0-9._~+/=-]{4,8192}', code):
                        print('Invalid authorization-code syntax.', file=sys.stderr)
                        return 2
                    # Auth input only: never send a slash command or model prompt.
                    os.write(master, code.encode('ascii') + b'\r')
                    submitted = True
                    incoming = b''
                    raw = b''
            info = native_file_info(home) if submitted else None
            if info and info == last_file:
                if time.monotonic() - stable_since >= 0.3:
                    print('Authentication successful; native CLI credential saved.', flush=True)
                    return 0
            elif info:
                last_file = info
                stable_since = time.monotonic()
            if child.poll() is not None:
                if submitted and info:
                    print('Authentication successful; native CLI credential saved.', flush=True)
                    return 0
                print(error_text(raw.decode('utf8', 'replace'), code) or 'Native authentication exited without a saved runtime credential.', file=sys.stderr)
                return 1
        return 130
    finally:
        # AgyOAuth starts this worker in its own process group. TERM reaches all
        # auth-only children; no session task, shell or other account is touched.
        if os.getpgrp() == os.getpid():
            try:
                os.killpg(os.getpgrp(), signal.SIGTERM)
            except ProcessLookupError:
                pass
        elif child.poll() is None:
            child.terminate()
        try:
            child.wait(0.7)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
        os.close(master)
        code = ''
        raw = b''


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        # Never interpolate buffers, subprocess output or credential contents.
        print('Native auth worker failed: ' + type(exc).__name__, file=sys.stderr)
        sys.exit(2)
