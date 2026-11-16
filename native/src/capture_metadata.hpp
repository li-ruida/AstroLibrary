#pragma once
#include "core.hpp"

namespace astro {
// Capture time is distinct from file modification time. Keep its provenance in
// the API so callers can label fallbacks instead of presenting them as EXIF/FITS.
J captureMetadata(const fs::path &path, const J &header, const J &fileStamp);
} // namespace astro
