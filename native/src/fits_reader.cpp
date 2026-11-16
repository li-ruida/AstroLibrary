#include "core.hpp"
#include <array>
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
namespace astro {
static std::string cardValue(const std::string &card) {
    auto s = trim(card.substr(10));
    if (s.empty() || s[0] != '\'')
        return trim(s.substr(0, s.find('/')));
    std::string out;
    for (size_t i = 1; i < s.size(); ++i) {
        if (s[i] == '\'') {
            if (i + 1 >= s.size() || s[i + 1] != '\'')
                break;
            ++i;
        }
        out += s[i];
    }
    return trim(out);
}
static bool readCards(const char *data, size_t len, J &h, bool history) {
    for (size_t i = 0; i + 80 <= len; i += 80) {
        std::string card(data + i, 80);
        for (char &c : card)
            if ((unsigned char)c > 127)
                c = '?';
        auto k = trim(card.substr(0, 8));
        if (k == "END")
            return true;
        if (history && k == "HISTORY")
            h["_HISTORY"] = h.value("_HISTORY", std::string()) + trim(card.substr(8)) + "\n";
        if (card.substr(8, 2) == "= ")
            h[k] = cardValue(card);
    }
    return false;
}
static double number(const J &h, const char *k, const char *fallback) {
    std::string s = h.value(k, std::string(fallback));
    std::replace(s.begin(), s.end(), 'D', 'E');
    size_t end = 0;
    double v = std::stod(s, &end);
    require(end == s.size() && std::isfinite(v), "FITS 数值无效");
    return v;
}
static int64_t integer(const J &h, const std::string &k, const char *fallback = "0") {
    auto s = h.value(k, std::string(fallback));
    size_t end;
    int64_t v = std::stoll(s, &end);
    require(end == s.size(), "FITS 整数无效");
    return v;
}
// Read bounded blocks rather than mapping the source. An external editor may
// truncate a FITS in place; mmap would raise SIGBUS before a post-read stamp
// check could run. pread turns the same race into a recoverable read failure.
// The small LRU retains several rows/planes during RGB and CFA downsampling.
struct FitsReader {
    static constexpr size_t blockSize = 64 * 1024, blockCount = 16;
    struct Block {
        uint64_t start = 0, used = 0;
        std::vector<unsigned char> bytes;
    };
    int fd = -1;
    struct stat initial{};
    size_t size = 0;
    mutable std::array<Block, blockCount> blocks;
    mutable size_t current = 0;
    mutable uint64_t clock = 0;
    explicit FitsReader(const fs::path &p) {
        fd = open(p.c_str(), O_RDONLY | O_NOFOLLOW);
        require(fd >= 0, "无法打开 FITS");
        if (fstat(fd, &initial) || !S_ISREG(initial.st_mode) || initial.st_size <= 0) {
            close(fd);
            throw std::runtime_error("FITS 文件无效");
        }
        size = initial.st_size;
    }
    FitsReader(const FitsReader &) = delete;
    FitsReader &operator=(const FitsReader &) = delete;
    ~FitsReader() {
        if (fd >= 0)
            close(fd);
    }
    const Block &block(uint64_t position) const {
        if (position >= size)
            throw std::runtime_error("FITS 像素数据不完整");
        uint64_t start = position / blockSize * blockSize;
        if (blocks[current].used && blocks[current].start == start) {
            blocks[current].used = ++clock;
            return blocks[current];
        }
        size_t victim = 0;
        for (size_t i = 0; i < blocks.size(); ++i) {
            if (blocks[i].used && blocks[i].start == start) {
                current = i;
                blocks[i].used = ++clock;
                return blocks[i];
            }
            if (blocks[i].used < blocks[victim].used)
                victim = i;
        }
        auto &next = blocks[victim];
        next.used = 0;
        next.start = start;
        next.bytes.resize(std::min<uint64_t>(blockSize, size - start));
        size_t read = 0;
        while (read < next.bytes.size()) {
            auto n = pread(fd, next.bytes.data() + read, next.bytes.size() - read, off_t(start + read));
            if (n < 0 && errno == EINTR)
                continue;
            require(n > 0, "FITS 文件正在变化或读取不完整，请稍后重试");
            read += size_t(n);
        }
        current = victim;
        next.used = ++clock;
        return next;
    }
    const unsigned char *pixel(uint64_t position, size_t length) const {
        if (position > size || length > size - position)
            throw std::runtime_error("FITS 像素数据不完整");
        const auto &source = block(position);
        auto offset = size_t(position - source.start);
        // FITS data and cache blocks are both aligned to all supported scalar
        // widths, so a single pixel never straddles these blocks.
        if (length > source.bytes.size() - offset)
            throw std::runtime_error("FITS 像素边界无效");
        return source.bytes.data() + offset;
    }
    void read(uint64_t position, char *destination, size_t length) const {
        require(position <= size && length <= size - position, "FITS 头不完整");
        // Metadata-only scans need only the header block, not 64 KiB of every
        // image's payload. Use the same descriptor with an exact bounded read.
        while (length) {
            auto count = pread(fd, destination, length, off_t(position));
            if (count < 0 && errno == EINTR)
                continue;
            require(count > 0, "FITS 文件正在变化或头读取不完整，请稍后重试");
            destination += count;
            position += count;
            length -= size_t(count);
        }
    }
    void verifyUnchanged() const {
        struct stat after{};
        require(fstat(fd, &after) == 0 && initial.st_dev == after.st_dev &&
                    initial.st_ino == after.st_ino && initial.st_size == after.st_size &&
                    initial.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec &&
                    initial.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec &&
                    initial.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec &&
                    initial.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec,
                "FITS 文件正在变化，请稍后重试");
    }
};
struct ImageHDU {
    J header, primary;
    uint64_t offset = 0, width = 0, height = 0, planes = 0;
    int bitpix = 0;
};
// Metadata and previews must select the same image. Bounds apply before every
// read and multiplication, including skipped table/empty HDUs.
static ImageHDU imageHDU(const FitsReader &m) {
    J h;
    J primary;
    uint64_t offset = 0, w = 0, height = 0, planes = 0;
    int bitpix = 0;
    bool found = false;
    auto product = [&](uint64_t a, uint64_t b) {
        require(b == 0 || a <= uint64_t(m.size) / b, "FITS 维度超过文件大小");
        return a * b;
    };
    for (int hdu = 0; hdu < 64 && !found; hdu++) {
        h = J::object();
        bool ended = false;
        for (int block = 0; block < 256; block++) {
            require(offset <= m.size && m.size - offset >= 2880, "FITS 头不完整");
            std::array<char, 2880> cards;
            m.read(offset, cards.data(), cards.size());
            if (block == 0)
                require(memcmp(cards.data(), hdu ? "XTENSION" : "SIMPLE  ", 8) == 0,
                        "不是有效的 FITS 文件");
            ended = readCards(cards.data(), cards.size(), h, true);
            offset += 2880;
            if (ended)
                break;
        }
        require(ended, "FITS 头过长或缺少 END");
        if (hdu == 0)
            primary = h;
        auto bits = integer(h, "BITPIX");
        auto naxis = integer(h, "NAXIS");
        require((bits == 8 || bits == 16 || bits == 32 || bits == 64 || bits == -32 || bits == -64) &&
                    naxis >= 0 && naxis <= 9,
                "不支持的 FITS 像素类型或维度");
        bitpix = int(bits);
        require(h.value("GROUPS", "") != "T", "暂不支持 FITS 随机组");
        uint64_t count = naxis ? 1 : 0;
        std::vector<uint64_t> axes;
        for (int i = 1; i <= naxis; i++) {
            auto n = integer(h, "NAXIS" + std::to_string(i));
            require(n >= 0, "FITS 维度无效");
            axes.push_back(n);
            count = product(count, n);
        }
        auto pc = integer(h, "PCOUNT"), gc = integer(h, "GCOUNT", "1");
        require(pc >= 0 && gc >= 1 && uint64_t(pc) <= m.size - count, "FITS 维度无效");
        auto size = product(product(count + pc, gc), abs(bitpix) / 8);
        require(offset <= m.size && size <= m.size - offset, "FITS 像素数据不完整");
        if ((hdu == 0 || h.value("XTENSION", "") == "IMAGE") && count) {
            require(h.value("GROUPS", "") != "T" && pc == 0 && gc == 1, "暂不支持 FITS 随机组");
            require(naxis == 2 || (naxis == 3 && (axes[2] == 1 || axes[2] == 3)),
                    "暂不支持此 FITS 数据立方体");
            w = axes[0];
            height = axes[1];
            planes = naxis == 3 ? axes[2] : 1;
            found = true;
            break;
        }
        offset += ((size + 2879) / 2880) * 2880;
    }
    require(found, "没有可预览的 FITS 图像 HDU");
    return {std::move(h), std::move(primary), offset, w, height, planes, bitpix};
}
J fitsHeader(const fs::path &path) {
    try {
        FitsReader m(path);
        auto image = imageHDU(m);
        auto h = std::move(image.header);
        // File-level observational metadata may live in the primary HDU of a
        // multi-extension file. Never inherit scaling, BLANK or CFA geometry.
        for (const char *key :
             {"DATE-OBS", "DATE-EXP", "TELESCOP", "INSTRUME", "CREATOR", "FILTER", "EXPTIME", "EXPOSURE"})
            if (!h.contains(key) && image.primary.contains(key))
                h[key] = image.primary[key];
        m.verifyUnchanged();
        return h;
    } catch (const std::exception &) {
        return J::object();
    }
}
Sample sampleFits(const fs::path &path) {
    FitsReader m(path);
    auto image = imageHDU(m);
    const auto &h = image.header;
    const auto w = image.width, height = image.height, planes = image.planes, offset = image.offset;
    const int bitpix = image.bitpix;
    double scale = number(h, "BSCALE", "1"), zero = number(h, "BZERO", "0");
    std::string pattern = h.value("BAYERPAT", "");
    pattern.erase(std::remove(pattern.begin(), pattern.end(), ' '), pattern.end());
    for (char &c : pattern)
        c = toupper(c);
    bool bayer =
        planes == 1 && (pattern == "RGGB" || pattern == "BGGR" || pattern == "GRBG" || pattern == "GBRG");
    require(!bayer || (w >= 2 && height >= 2), "Bayer 图像尺寸不足");
    uint64_t lw = bayer ? w / 2 : w, lh = bayer ? height / 2 : height;
    double ratio = std::min(1.0, 960.0 / std::max(lw, lh));
    Sample s;
    s.w = std::max(1, (int)(lw * ratio));
    s.h = std::max(1, (int)(lh * ratio));
    s.c = bayer || planes == 3 ? 3 : 1;
    s.bitpix = bitpix;
    s.header = h;
    s.values.resize(size_t(s.w) * s.h * s.c);
    bool hasBlank = bitpix > 0 && h.contains("BLANK");
    int64_t blank = hasBlank ? integer(h, "BLANK") : 0;
    auto pixel = [&](uint64_t x, uint64_t y, int plane) -> double {
        auto p =
            m.pixel(offset + ((uint64_t(plane) * height + y) * w + x) * (abs(bitpix) / 8), abs(bitpix) / 8);
        uint64_t bits = 0;
        for (int b = 0; b < abs(bitpix) / 8; b++)
            bits = (bits << 8) | p[b];
        double v = 0;
        if (bitpix > 0) {
            int64_t n = bitpix == 8    ? int64_t(bits)
                        : bitpix == 16 ? int16_t(bits)
                        : bitpix == 32 ? int32_t(bits)
                                       : int64_t(bits);
            if (hasBlank && n == blank)
                return NAN;
            if (bitpix == 64 && zero != 0) {
                // Adding BZERO after converting INT64_MIN + k to double loses small k.
                // Both parts convert exactly and the large offset cancels first.
                const int64_t low = n % 65536;
                const double shifted = std::fma(double(n - low), scale, zero);
                return std::fma(double(low), scale, shifted);
            }
            v = (double)n;
        } else if (bitpix == -32) {
            uint32_t b = bits;
            float f;
            memcpy(&f, &b, 4);
            v = f;
        } else
            memcpy(&v, &bits, 8);
        return v * scale + zero;
    };
    int xo = ((integer(h, "XBAYROFF") % 2) + 2) % 2, yo = ((integer(h, "YBAYROFF") % 2) + 2) % 2;
    std::vector<std::pair<int, int>> positions[3];
    if (bayer)
        for (int c = 0; c < 3; c++)
            for (int y = 0; y < 2; y++)
                for (int x = 0; x < 2; x++)
                    if (pattern[((y + yo) % 2) * 2 + (x + xo) % 2] == "RGB"[c])
                        positions[c].push_back({x, y});
    struct WeightedPixel {
        double value, coverage;
    };
    auto logicalPixel = [&](uint64_t x, uint64_t y, int c) -> WeightedPixel {
        if (!bayer)
            return {pixel(x, y, c), 1};
        double value = 0;
        int n = 0;
        for (auto [dx, dy] : positions[c]) {
            double v = pixel(x * 2 + dx, y * 2 + dy, 0);
            if (std::isfinite(v)) {
                ++n;
                value = value * (1.0 - 1.0 / n) + v / n;
            }
        }
        return {n ? value : NAN, double(n) / positions[c].size()};
    };
    // Integrate the source footprint instead of selecting one pixel. Point
    // sampling erased undersampled stars and aliased fine structure. Fractional
    // edge weights preserve mean surface brightness at non-integer ratios.
    // Invalid pixels have no weight; an entirely invalid footprint stays NaN.
    for (int row = 0; row < s.h; row++) {
        double y0 = double(s.h - 1 - row) * lh / s.h, y1 = double(s.h - row) * lh / s.h;
        for (int col = 0; col < s.w; col++) {
            double x0 = double(col) * lw / s.w, x1 = double(col + 1) * lw / s.w;
            size_t i = (size_t(row) * s.w + col) * s.c;
            for (int c = 0; c < s.c; c++) {
                double mean = 0, weight = 0;
                for (uint64_t y = uint64_t(y0); y < std::min(lh, uint64_t(std::ceil(y1))); y++) {
                    double wy = std::min(y1, double(y + 1)) - std::max(y0, double(y));
                    for (uint64_t x = uint64_t(x0); x < std::min(lw, uint64_t(std::ceil(x1))); x++) {
                        auto sample = logicalPixel(x, y, c);
                        if (!std::isfinite(sample.value))
                            continue;
                        double w =
                            wy * (std::min(x1, double(x + 1)) - std::max(x0, double(x))) * sample.coverage;
                        double fraction = w / (weight + w);
                        mean = mean * (1 - fraction) + sample.value * fraction;
                        weight += w;
                    }
                }
                s.values[i + c] = weight > 0 ? mean : NAN;
            }
        }
    }
    m.verifyUnchanged();
    return s;
}
} // namespace astro
