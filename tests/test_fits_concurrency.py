"""Bounded file-reader regressions, using only disposable synthetic FITS files."""
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

from fixture_helpers import png_pixels, write_fits

ROOT = Path(__file__).resolve().parents[1]
BINARY = ROOT / "build/native/astrolibrary"


class FitsReaderTests(unittest.TestCase):
    def test_header_spanning_read_cache_blocks_keeps_pixels_unchanged(self):
        with tempfile.TemporaryDirectory(prefix="astrolibrary-reader-test-") as tmp:
            source, output = Path(tmp)/"long.fit", Path(tmp)/"preview.png"
            write_fits(source, [0, 64, 128, 255], bitpix=8,
                       extra={f"K{i:07}": str(i) for i in range(1500)})
            original = source.read_bytes()
            result = subprocess.run([BINARY, "render", "--input", source, "--output", output,
                                     "--mode", "linear"], capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(png_pixels(output.read_bytes()), (2, 2, bytes([128, 255, 0, 64])))
            self.assertEqual(source.read_bytes(), original)

    def test_concurrent_truncation_fails_cleanly_without_sigbus(self):
        with tempfile.TemporaryDirectory(prefix="astrolibrary-reader-test-") as tmp:
            source, output = Path(tmp)/"in-progress.fit", Path(tmp)/"preview.png"
            # The sparse payload avoids allocating 1.8 GB on disk while keeping
            # the area sampler busy long enough to truncate during active reads.
            write_fits(source, [0], width=30000, height=30000, bitpix=16)
            with source.open("r+b") as handle:
                handle.truncate(2880 + 30000 * 30000 * 2)
            process = subprocess.Popen([BINARY, "render", "--input", source, "--output", output],
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                # Launch time varies under the full suite. Observe the actual
                # open source descriptor before injecting the race, rather than
                # assuming a fixed sleep means the decoder has started.
                deadline = time.monotonic() + 5
                opened = False
                while time.monotonic() < deadline and process.poll() is None:
                    descriptors = subprocess.run(
                        ["/usr/sbin/lsof", "-a", "-p", str(process.pid), "-Ff", "--", str(source)],
                        capture_output=True, text=True, timeout=2)
                    if descriptors.returncode == 0 and any(
                            line.startswith("f") and line[1:].isdigit()
                            for line in descriptors.stdout.splitlines()):
                        opened = True
                        break
                    time.sleep(.005)
                self.assertTrue(opened, "decoder never held an observable source descriptor")
                # After open/fstat the single 2880-byte header is trivial; this
                # lets the decoder enter the much longer pixel sampling phase.
                time.sleep(.02)
                self.assertIsNone(process.poll(), "sampling finished before the race could be exercised")
                with source.open("r+b") as handle:
                    handle.truncate(0)
                _, error = process.communicate(timeout=10)
                # Native signal termination has a negative return code. The
                # reader must report an ordinary handled error instead.
                self.assertEqual(process.returncode, 1, error)
                self.assertRegex(error.decode(), "变化|不完整")
                self.assertFalse(output.exists())
            finally:
                if process.poll() is None:
                    process.kill()
                    process.communicate()


if __name__ == "__main__":
    unittest.main()
