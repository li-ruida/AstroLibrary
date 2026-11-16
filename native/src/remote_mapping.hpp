#pragma once
#include "core.hpp"

namespace astro {
// The source path is part of the identity: equal relative names in different
// libraries must never inherit another image's remote preview.
inline std::string r2PreviewFingerprint(const fs::path &source, const J &fileStamp) {
    return sha256(source.string() + std::string(1, '\0') + std::to_string(fileStamp[2].get<int64_t>()) +
                  std::string(1, '\0') + std::to_string(fileStamp[3].get<int64_t>()) +
                  std::string(1, '\0') + "1600" + std::string(1, '\0') + "82");
}
} // namespace astro
