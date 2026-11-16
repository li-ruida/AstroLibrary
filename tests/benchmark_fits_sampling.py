"""Measure uncached FITS preview generation using disposable synthetic images.

Example:
  python3 tests/benchmark_fits_sampling.py --baseline /tmp/old-astrolibrary

Each binary receives one warm-up followed by measured runs. No library, user
settings, or original photographs are read. These are warm-filesystem CLI
measurements, not end-to-end gallery latency or a real-media acceptance test.
"""
import argparse
import array
import json
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile

from fixture_helpers import write_fits


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=Path(__file__).resolve().parents[1] / "build/native/astrolibrary")
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--iterations", type=int, default=3)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.iterations < 1:
        parser.error("--iterations must be positive")
    binaries = {"current": args.binary.resolve()}
    if args.baseline:
        binaries = {"baseline": args.baseline.resolve(), **binaries}
    width, height = 3072, 2048
    report = {"width": width, "height": height, "bitpix": 16,
              "iterations": args.iterations, "warmupRuns": 1,
              "scope": "synthetic CLI preview, warm filesystem, no FITS cache", "formats": {}}
    with tempfile.TemporaryDirectory(prefix="astrolibrary-fits-benchmark-") as directory:
        root = Path(directory)
        row = array.array("h", [-32000 + (x % 113) * 2 for x in range(width)])
        if sys.byteorder == "little":
            row.byteswap()
        row_bytes = row.tobytes()
        for name, bayer, planes in (("gray", False, 1), ("bayer", True, 1), ("rgb", False, 3)):
            source = root / f"{name}.fit"
            extra = {"BZERO": "32768"}
            if bayer:
                extra["BAYERPAT"] = "'RGGB'"
            write_fits(source, [], width, height, bitpix=16, channels=planes, extra=extra)
            with source.open("ab") as output:
                for _ in range(height * planes):
                    output.write(row_bytes)
            measurements = {}
            for label, binary in binaries.items():
                runs = []
                for run in range(args.iterations + 1):
                    preview = root / f"{name}-{label}-{run}.png"
                    result = subprocess.run([str(binary), "render", "--input", str(source),
                                             "--output", str(preview)],
                                            capture_output=True, text=True, check=True)
                    if run:
                        runs.append(json.loads(result.stdout))
                measurements[label] = {
                    field: round(statistics.median(item[field] for item in runs), 2)
                    for field in ("decodeMs", "totalMs")
                }
            report["formats"][name] = measurements
    rendered = json.dumps(report, indent=2) + "\n"
    if args.output:
        args.output.write_text(rendered)
    print(rendered, end="")


if __name__ == "__main__":
    main()
