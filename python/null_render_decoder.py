#!/usr/bin/env python3
"""
Null Render: exact rebuild of an audio file from an NRX1 payload.

    python3 rebuild.py                      # rebuild next to this script, verify, print report
    python3 rebuild.py --out master.wav     # choose the output name
    python3 rebuild.py --payload x.nrx      # use an external payload instead of the embedded one
    python3 rebuild.py --info               # print the analysis report only

Requires Python 3.8+ and NumPy. Every sample is reconstructed with integer arithmetic only
(cumulative sums of the stored residual), then the canonical PCM bytes are hashed with SHA-256
and compared with the hash taken in the browser before encoding. The script exits with code 2
if a single bit differs.
"""
import argparse
import base64
import hashlib
import json
import os
import struct
import sys
import zlib

import numpy as np

REPORT_JSON = None
DEFAULT_NAME = "rebuilt.wav"
DEFAULT_PAYLOAD = None
# The browser export replaces the next line with the payload (base64) when "embed payload" is on.
EMBEDDED_B64 = None


def read_payload(raw):
    if raw[:4] != b"NRX1":
        raise ValueError("not an NRX1 payload")
    hlen = struct.unpack_from("<I", raw, 4)[0]
    header = json.loads(raw[8:8 + hlen].decode("utf-8"))
    off = 8 + hlen
    count = struct.unpack_from("<I", raw, off)[0]
    off += 4
    chunks = []
    for _ in range(count):
        n_raw, n_comp = struct.unpack_from("<II", raw, off)
        data = zlib.decompress(raw[off + 8:off + 8 + n_comp])
        if len(data) != n_raw:
            raise ValueError("corrupt chunk")
        chunks.append(data)
        off += 8 + n_comp
    return header, chunks


def rebuild_block(warm, res, n, p):
    """Invert an order-p fixed polynomial predictor (p repeated differences) for one block."""
    if p == 0:
        return res.astype(np.int64)
    firsts = [int(np.diff(warm, n=j)[0]) if j else int(warm[0]) for j in range(p)]
    s = res.astype(np.int64)
    for j in range(p - 1, -1, -1):
        s = np.concatenate(([firsts[j]], firsts[j] + np.cumsum(s)))
    return s


def decode(header, chunks):
    channels, frames, block = header["channels"], header["frames"], header["blockSize"]
    blocks = -(-frames // block)
    stereo = channels == 2
    stride = 3 if stereo else channels
    meta = np.frombuffer(chunks[0], dtype=np.uint8)
    warm, res = [], []
    for c in range(channels):
        base = 1 + c * 5
        warm.append(np.frombuffer(chunks[base], dtype="<i4").astype(np.int64))
        planes = [np.frombuffer(chunks[base + k], dtype=np.uint8).astype(np.uint32) for k in range(1, 5)]
        u = planes[0] | (planes[1] << 8) | (planes[2] << 16) | (planes[3] << 24)
        res.append((u >> 1).astype(np.int64) ^ -(u & 1).astype(np.int64))
    out = np.zeros((frames, channels), dtype=np.int64)
    wp = [0] * channels
    rp = [0] * channels

    def take(slot, p, n):
        w = warm[slot][wp[slot]:wp[slot] + p]
        r = res[slot][rp[slot]:rp[slot] + n - p]
        wp[slot] += p
        rp[slot] += n - p
        return rebuild_block(w, r, n, p)

    for b in range(blocks):
        s0 = b * block
        n = min(block, frames - s0)
        if not stereo:
            for c in range(channels):
                out[s0:s0 + n, c] = take(c, int(meta[b * stride + c]), n)
            continue
        mode = int(meta[b * 3])
        a = take(0, int(meta[b * 3 + 1]), n)
        d = take(1, int(meta[b * 3 + 2]), n)
        if mode == 0:
            left, right = a, d
        elif mode == 1:
            left, right = a, a - d
        elif mode == 2:
            left, right = a + d, d
        else:
            total = (a << 1) | (d & 1)
            left, right = (total + d) >> 1, (total - d) >> 1
        out[s0:s0 + n, 0] = left
        out[s0:s0 + n, 1] = right
    return out


def canonical_bytes(pcm, bits):
    """Interleaved little-endian signed samples: the byte layout that was hashed in the browser."""
    if bits == 8:
        return pcm.astype("i1").tobytes()
    if bits == 16:
        return pcm.astype("<i2").tobytes()
    if bits == 24:
        return pcm.astype("<i4").view(np.uint8).reshape(-1, 4)[:, :3].tobytes()
    raise ValueError("unsupported bit depth")


def wav_bytes(pcm, rate, bits):
    channels = pcm.shape[1]
    data = (pcm + 128).astype("u1").tobytes() if bits == 8 else canonical_bytes(pcm, bits)
    align = channels * bits // 8
    if channels > 2:
        fmt = struct.pack("<HHIIHHHHI16s", 0xFFFE, channels, rate, rate * align, align, bits, 22, bits, 0,
                          b"\x01\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71")
    else:
        fmt = struct.pack("<HHIIHH", 1, channels, rate, rate * align, align, bits)
    body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt + b"data" + struct.pack("<I", len(data)) + data
    if len(data) & 1:
        body += b"\x00"
    if len(body) + 8 > 0xFFFFFFFF:
        raise ValueError("audio is larger than a 4 GiB WAV can hold")
    return b"RIFF" + struct.pack("<I", len(body)) + body


def main(argv=None):
    ap = argparse.ArgumentParser(description="Exact rebuild of audio from an NRX1 payload.")
    ap.add_argument("--out", help="output WAV path")
    ap.add_argument("--payload", help="external .nrx payload")
    ap.add_argument("--info", action="store_true", help="print the analysis report and exit")
    ap.add_argument("--no-verify", action="store_true", help="skip the SHA-256 comparison")
    args = ap.parse_args(argv)

    if args.info:
        print(json.dumps(json.loads(REPORT_JSON), indent=2, ensure_ascii=False) if REPORT_JSON else "no report embedded")
        return 0
    if args.payload:
        with open(args.payload, "rb") as fh:
            raw = fh.read()
    elif EMBEDDED_B64:
        raw = base64.b64decode(EMBEDDED_B64)
    elif DEFAULT_PAYLOAD and os.path.exists(os.path.join(os.path.dirname(os.path.abspath(__file__)), DEFAULT_PAYLOAD)):
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), DEFAULT_PAYLOAD), "rb") as fh:
            raw = fh.read()
    else:
        print("No payload found: pass --payload FILE.nrx", file=sys.stderr)
        return 1

    header, chunks = read_payload(raw)
    pcm = decode(header, chunks)
    bits, rate = header["bits"], header["sampleRate"]
    digest = hashlib.sha256(canonical_bytes(pcm, bits)).hexdigest()
    ok = digest == header["sha256"]
    print(f"{header['channels']} ch, {rate} Hz, {bits}-bit, {header['frames']} frames "
          f"({header['frames'] / rate:.3f} s)")
    print(f"source SHA-256  {header['sha256']}")
    print(f"rebuilt SHA-256 {digest}")
    print("null test: PASS, every sample identical" if ok else "null test: FAIL")
    if not ok and not args.no_verify:
        return 2
    out = args.out or DEFAULT_NAME
    with open(out, "wb") as fh:
        fh.write(wav_bytes(pcm, rate, bits))
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
