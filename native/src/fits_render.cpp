#include "core.hpp"
#include <regex>
#include <zlib.h>
namespace astro {
static double number(const J &h, const char *k, const char *fallback) {
    std::string s = h.value(k, std::string(fallback));
    std::replace(s.begin(), s.end(), 'D', 'E');
    size_t end = 0;
    double v = std::stod(s, &end);
    require(end == s.size() && std::isfinite(v), "FITS 数值无效");
    return v;
}
void Options::validate() {
    require(mode == "auto" || mode == "stretch" || mode == "linear", "未知 FIT 预览模式");
    require(std::isfinite(black) && black >= -3 && black <= 3, "黑场调节必须介于 -3 和 3");
    require(std::isfinite(brightness) && brightness >= -2 && brightness <= 2, "亮度调节必须介于 -2 和 2");
    black = std::nearbyint(black * 100) / 100;
    brightness = std::nearbyint(brightness * 100) / 100;
}
static double median(std::vector<double> v) {
    require(!v.empty(), "FITS 没有有效像素");
    std::sort(v.begin(), v.end());
    size_t n = v.size();
    return n % 2 ? v[n / 2] : v[n / 2 - 1] + (v[n / 2] - v[n / 2 - 1]) * .5;
}
static void be32(Bytes &b, uint32_t v) {
    for (int i = 24; i >= 0; i -= 8)
        b += char(v >> i);
}
static Bytes compress(const Bytes &b, int level) {
    uLongf n = compressBound(b.size());
    Bytes out(n, 0);
    require(compress2((Bytef *)out.data(), &n, (const Bytef *)b.data(), b.size(), level) == Z_OK, "压缩失败");
    out.resize(n);
    return out;
}
static void chunk(Bytes &out, const char *name, const Bytes &b) {
    be32(out, b.size());
    Bytes block = std::string(name, 4) + b;
    out += block;
    be32(out, (uint32_t)crc32(0, (const Bytef *)block.data(), block.size()));
}
Bytes renderSample(const Sample &s, const Options &input) {
    Options o = input;
    o.validate();
    auto &v = s.values;
    require(s.w > 0 && s.h > 0 && (s.c == 1 || s.c == 3) && v.size() == size_t(s.w) * s.h * s.c,
            "FITS 采样尺寸无效");
    std::vector<double> sampled, levels;
    const size_t pixelCount = v.size() / s.c, bins = std::min<size_t>(pixelCount, 16000);
    auto gather = [&](bool allowPartial) {
        for (size_t bin = 0; bin < bins; bin++) {
            size_t begin = bin * pixelCount / bins, end = (bin + 1) * pixelCount / bins;
            // Stratified deterministic jitter avoids locking onto a repeating
            // column pattern. Search each bin when its first pixel is invalid.
            uint32_t seed = uint32_t(bin) * 2654435761u + 1013904223u;
            size_t start = seed % (end - begin);
            for (size_t n = 0; n < end - begin; n++) {
                size_t i = (begin + (start + n) % (end - begin)) * s.c;
                double mean = 0;
                int valid = 0;
                for (int c = 0; c < s.c; c++)
                    if (std::isfinite(v[i + c])) {
                        ++valid;
                        mean = mean * (1.0 - 1.0 / valid) + v[i + c] / valid;
                    }
                if (!valid || (!allowPartial && valid != s.c))
                    continue;
                for (int c = 0; c < s.c; c++)
                    sampled.push_back(std::isfinite(v[i + c]) ? v[i + c] : mean);
                break;
            }
        }
    };
    gather(false);
    bool completeStatistics = !sampled.empty();
    if (!completeStatistics)
        gather(true);
    require(!sampled.empty(), "FITS 没有有效像素");
    auto [mi, ma] = std::minmax_element(sampled.begin(), sampled.end());
    double low = 0, high = 0, unit = 1;
    if (s.bitpix > 0) {
        double scale = number(s.header, "BSCALE", "1"), zero = number(s.header, "BZERO", "0");
        low = (s.bitpix == 8 ? 0 : -std::pow(2, s.bitpix - 1)) * scale + zero;
        high = (s.bitpix == 8 ? 255 : std::pow(2, s.bitpix - 1) - 1) * scale + zero;
        if (low > high)
            std::swap(low, high);
        if (*mi >= 0)
            low = std::max(0.0, low);
        if (!std::isfinite(low) || !std::isfinite(high) || !std::isfinite(high - low)) {
            // The representable integer range times BSCALE can overflow even
            // when every observed physical pixel is finite. Keep the affine
            // bounds in scaled units instead of constructing that product.
            unit = std::max(std::abs(scale), std::abs(zero));
            if (unit == 0)
                unit = 1;
            low = (s.bitpix == 8 ? 0 : -std::pow(2, s.bitpix - 1)) * (scale / unit) + zero / unit;
            high = (s.bitpix == 8 ? 255 : std::pow(2, s.bitpix - 1) - 1) * (scale / unit) + zero / unit;
            if (low > high)
                std::swap(low, high);
            if (*mi >= 0)
                low = std::max(0.0, low);
        }
    } else if (*mi >= -.1 && *ma <= 1.1) {
        low = 0;
        high = 1;
    } else if (*mi >= 0 && *ma > 255 && *ma <= 65535) {
        low = 0;
        high = 65535;
    } else {
        low = std::min(0.0, *mi);
        high = *ma;
    }
    if (!std::isfinite(high - low)) {
        // Float64 may span -1e308 ... +1e308; both ends are valid but their
        // difference is not. Scaling first preserves their relative levels.
        unit = std::max(std::abs(low), std::abs(high));
        low /= unit;
        high /= unit;
    }
    double span = high - low;
    if (!span)
        span = 1;
    require(std::isfinite(low) && std::isfinite(high) && std::isfinite(span) && span > 0,
            "FITS 像素范围无效");
    auto normalized = [&](double value) { return (value / unit - low) / span; };
    for (auto &x : sampled)
        x = normalized(x);
    for (size_t i = 0; i < sampled.size(); i += s.c) {
        double sum = 0;
        for (int c = 0; c < s.c; c++)
            sum += sampled[i + c];
        levels.push_back(sum / s.c);
    }
    double med = median(levels);
    std::vector<double> deviations;
    for (double x : levels)
        deviations.push_back(abs(x - med));
    double sigma = 1.4826 * median(deviations);
    static std::regex processed(
        "\\b(autostretch|asinh|generalized hyperbolic|histogram transformation|midtone stretch)\\b",
        std::regex::icase);
    bool stretch =
        o.mode == "stretch" || (o.mode == "auto" && med < .08 &&
                                !std::regex_search(s.header.value("_HISTORY", std::string()), processed));
    double offsets[3] = {};
    if (o.neutralize && s.c == 3 && sigma > 0 && completeStatistics) {
        for (int c = 0; c < 3; c++) {
            std::vector<double> b;
            for (size_t i = 0; i < levels.size(); i++)
                if (levels[i] <= med)
                    b.push_back(sampled[i * 3 + c]);
            offsets[c] = median(b);
        }
        double center = (offsets[0] + offsets[1] + offsets[2]) / 3;
        for (double &x : offsets)
            x -= center;
    }
    double shadow = stretch ? std::max(0.0, med - 2.8 * sigma) : 0;
    shadow = std::clamp(shadow + o.black * std::max({sigma, abs(med) * .01, 1e-30}), -.5, .99);
    double x = std::clamp((med - shadow) / (1 - shadow), 1e-300, .999999), target = .1,
           midtone = x * (target - 1) / (2 * target * x - target - x), gain = std::pow(2, o.brightness);
    Bytes pixels;
    pixels.reserve(v.size() + s.h);
    for (int y = 0; y < s.h; y++) {
        pixels += char(0);
        for (int col = 0; col < s.w * s.c; col++) {
            size_t i = size_t(y) * s.w * s.c + col;
            double level = 0;
            if (std::isfinite(v[i])) {
                level = std::clamp((normalized(v[i]) - offsets[i % s.c] - shadow) / (1 - shadow), 0.0, 1.0);
                if (stretch && level > 0 && level < 1)
                    level = (midtone - 1) * level / ((2 * midtone - 1) * level - midtone);
                level = gain * level / (1 + (gain - 1) * level);
            }
            // No NaN/Inf may reach a floating-to-integer conversion, including
            // extreme but otherwise valid FITS scaling combinations.
            if (!std::isfinite(level))
                throw std::runtime_error("FITS 显示范围无效");
            pixels += char((unsigned char)std::nearbyint(255 * level));
        }
    }
    Bytes png("\x89PNG\r\n\x1a\n", 8), hdr;
    be32(hdr, s.w);
    be32(hdr, s.h);
    hdr += char(8);
    hdr += char(s.c == 3 ? 2 : 0);
    hdr.append(3, 0);
    chunk(png, "IHDR", hdr);
    chunk(png, "IDAT", compress(pixels, 3));
    chunk(png, "IEND", "");
    return png;
}
} // namespace astro
