import { banner, GENERATOR_VERSION } from "./templates";

/**
 * The benchmark harness (KAN-212, D-417), generated as harness/run.py: standard-library Python that runs in the Lab Job
 * with the broker's short-lived credentials from its environment. It holds no credentials and creates nothing:
 *   plan          the seeded, interleaved request schedule (deterministic: same matrix, same schedule);
 *   parse-report  REPORT lines → records (duration, billed duration, max memory, init duration);
 *   run           invokes the functions Terraform reported, checks every output against the expected fixture output
 *                 before any timing is kept, and writes raw records. Without --execute it only prints the steps.
 * Since lab-gen/v2 (KAN-214, D-419) every request also records its client latency, status (ok, error, throttled,
 * mismatch) and output digest; failures are kept as records instead of being dropped, and an output that differs from
 * the expected fixture is written once as a mismatch record before the run stops, so the analysis can reject it.
 */
export function harnessPy(experimentId: string): string {
  return `#!/usr/bin/env python3
${banner("#", experimentId)}"""Benchmark harness of the Python vs Go experiment (${GENERATOR_VERSION}). Standard library only.

  python3 harness/run.py plan
  python3 harness/run.py parse-report < log.txt
  python3 harness/run.py run --functions functions.json --out records.jsonl [--execute]
"""

import argparse
import base64
import hashlib
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
REPORT = re.compile(
    r"REPORT RequestId: (?P<request>\\S+)\\s+Duration: (?P<duration>[\\d.]+) ms\\s+Billed Duration: (?P<billed>\\d+) ms"
    r"\\s+Memory Size: (?P<memory>\\d+) MB\\s+Max Memory Used: (?P<used>\\d+) MB(?:\\s+Init Duration: (?P<init>[\\d.]+) ms)?"
)


def load_matrix():
    with open(os.path.join(HERE, "matrix.json")) as f:
        return json.load(f)


def schedule(matrix):
    """Every request as a pair of the two runtimes in a seeded order, pairs shuffled within a round: one runtime's
    batch never runs after the other's."""
    rng = random.Random(matrix["seed"])
    steps = []
    for rnd in range(1, matrix["repeats"]["independentRounds"] + 1):
        pairs = []
        for memory in matrix["memoryMb"]:
            for payload in matrix["payloads"]:
                for kind, count in (("cold", matrix["repeats"]["coldStartsPerCell"]), ("warm", matrix["repeats"]["warmRequestsPerCell"])):
                    for i in range(count):
                        pairs.append((memory, payload, kind, i))
        rng.shuffle(pairs)
        for memory, payload, kind, i in pairs:
            runtimes = list(matrix["runtimes"])
            rng.shuffle(runtimes)
            for runtime in runtimes:
                steps.append({"round": rnd, "memoryMb": memory, "payload": payload, "intended": kind, "index": i, "runtime": runtime})
    for seq, step in enumerate(steps):
        step["seq"] = seq
    return steps


def parse_report(text):
    records = []
    for m in REPORT.finditer(text):
        init = m.group("init")
        records.append(
            {
                "requestId": m.group("request"),
                "durationMs": float(m.group("duration")),
                "billedMs": int(m.group("billed")),
                "memoryMb": int(m.group("memory")),
                "maxMemoryMb": int(m.group("used")),
                "initMs": float(init) if init else None,
                "kind": "cold" if init else "warm",
            }
        )
    return records


def read_json(path):
    with open(path) as f:
        return json.load(f)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def invoke(function_name, payload_path):
    """Returns (status, output, log, client_ms). Throttling and function errors are results, not crashes."""
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "out.json")
        started = time.perf_counter()
        proc = subprocess.run(
            ["aws", "lambda", "invoke", "--function-name", function_name, "--log-type", "Tail", "--cli-binary-format", "raw-in-base64-out", "--payload", "fileb://" + payload_path, out],
            capture_output=True,
            text=True,
        )
        client_ms = round((time.perf_counter() - started) * 1000, 3)
        if proc.returncode != 0:
            status = "throttled" if "TooManyRequestsException" in proc.stderr else "error"
            return status, None, "", client_ms
        meta = json.loads(proc.stdout)
        log = base64.b64decode(meta.get("LogResult", "")).decode("utf-8", "replace")
        output = read_json(out)
        return ("error" if meta.get("FunctionError") else "ok"), output, log, client_ms


def run(args):
    matrix = load_matrix()
    if os.environ.get("MOKS_LAB_EXPERIMENT") != matrix["experimentId"]:
        sys.exit("MOKS_LAB_EXPERIMENT must name this experiment (" + matrix["experimentId"] + "): the harness runs only inside its Lab Job.")
    functions = read_json(args.functions)
    steps = schedule(matrix)
    if not args.execute:
        print(json.dumps({"steps": len(steps), "functions": functions}, sort_keys=True))
        return
    with open(args.out, "a") as out:
        for step in steps:
            name = functions[str(step["memoryMb"])][step["runtime"]]
            payload = os.path.join(ROOT, "fixtures", "payloads", step["payload"] + ".json")
            expected = read_json(os.path.join(ROOT, "fixtures", "expected", step["payload"] + ".json"))
            status, result, log, client_ms = invoke(name, payload)
            base = {**step, "function": name, "status": status, "clientMs": client_ms, "expectedDigest": digest(expected)}
            if status == "ok" and result != expected:
                out.write(json.dumps({**base, "status": "mismatch", "outputDigest": digest(result)}, sort_keys=True) + "\\n")
                sys.exit("output of " + name + " differs from the expected output for " + step["payload"] + ": no timing is kept")
            records = parse_report(log) or [{}]
            for record in records:
                out.write(json.dumps({**base, **record, "outputDigest": digest(result) if result is not None else None}, sort_keys=True) + "\\n")


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("plan")
    sub.add_parser("parse-report")
    r = sub.add_parser("run")
    r.add_argument("--functions", required=True)
    r.add_argument("--out", required=True)
    r.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    if args.command == "plan":
        json.dump(schedule(load_matrix()), sys.stdout, sort_keys=True, separators=(",", ":"))
        sys.stdout.write("\\n")
    elif args.command == "parse-report":
        json.dump(parse_report(sys.stdin.read()), sys.stdout, sort_keys=True)
        sys.stdout.write("\\n")
    else:
        run(args)


if __name__ == "__main__":
    main()
`;
}
