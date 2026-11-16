#include "capture_metadata.hpp"
#include <ctime>
#include <optional>
#include <regex>

namespace astro {
namespace {
struct CaptureTime {
    time_t seconds;
    std::string fraction;
    double timestamp() const {
        return double(seconds) + (fraction.empty() ? 0 : std::stod("0" + fraction));
    }
    std::string formatted() const {
        auto result = isoTime(double(seconds));
        auto digits = fraction;
        while (!digits.empty() && digits.back() == '0')
            digits.pop_back();
        if (digits.size() > 1)
            result.insert(result.size() - 6, digits);
        return result;
    }
};

bool sameDate(const tm &a, const tm &b) {
    return a.tm_year == b.tm_year && a.tm_mon == b.tm_mon && a.tm_mday == b.tm_mday &&
           a.tm_hour == b.tm_hour && a.tm_min == b.tm_min && a.tm_sec == b.tm_sec;
}

std::optional<CaptureTime> captureTime(const std::string &value, bool assumeLocal = false) {
    static const std::regex format(
        R"(^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(?:Z|([+-])(\d{2}):?(\d{2}))?$)");
    std::smatch fields;
    if (!std::regex_match(value, fields, format))
        return std::nullopt;
    tm date{};
    date.tm_year = std::stoi(fields[1]) - 1900;
    date.tm_mon = std::stoi(fields[2]) - 1;
    date.tm_mday = std::stoi(fields[3]);
    date.tm_hour = std::stoi(fields[4]);
    date.tm_min = std::stoi(fields[5]);
    date.tm_sec = std::stoi(fields[6]);
    if (date.tm_hour > 23 || date.tm_min > 59 || date.tm_sec > 59)
        return std::nullopt;
    date.tm_isdst = -1;
    const tm requested = date;
    time_t timestamp = assumeLocal ? mktime(&date) : timegm(&date);
    tm checked{};
    if (assumeLocal)
        localtime_r(&timestamp, &checked);
    else
        gmtime_r(&timestamp, &checked);
    // timegm normalizes impossible dates (e.g. February 30). Reject those.
    if (!sameDate(requested, checked))
        return std::nullopt;
    int offset = 0;
    if (fields[8].matched) {
        int hours = std::stoi(fields[9]), minutes = std::stoi(fields[10]);
        if (hours > 23 || minutes > 59)
            return std::nullopt;
        offset = (fields[8] == "+" ? 1 : -1) * (hours * 3600 + minutes * 60);
    }
    return CaptureTime{timestamp - offset, fields[7].str()};
}

std::optional<CaptureTime> filenameTime(const fs::path &path) {
    static const std::regex format(R"(_(\d{8})-(\d{6})(?!\d))");
    std::smatch fields;
    auto name = path.stem().string();
    if (!std::regex_search(name, fields, format))
        return std::nullopt;
    tm date{};
    auto value = fields[1].str() + fields[2].str();
    if (!strptime(value.c_str(), "%Y%m%d%H%M%S", &date))
        return std::nullopt;
    date.tm_isdst = -1;
    const tm requested = date;
    time_t timestamp = mktime(&date);
    tm checked{};
    localtime_r(&timestamp, &checked);
    if (!sameDate(requested, checked))
        return std::nullopt;
    return CaptureTime{timestamp, ""};
}

std::string text(const J &header, std::initializer_list<const char *> keys) {
    for (auto key : keys) {
        auto it = header.find(key);
        if (it != header.end() && it->is_string()) {
            auto value = trim(it->get<std::string>());
            if (!value.empty())
                return value;
        }
    }
    return "";
}

std::optional<CaptureTime> exifTime(const J &properties) {
    auto date = text(properties, {"original"});
    if (date.size() != 19 || date[4] != ':' || date[7] != ':' || date[10] != ' ')
        return std::nullopt;
    date[4] = date[7] = '-';
    auto fraction = text(properties, {"fraction"});
    if (!fraction.empty() && fraction.size() <= 9 && fraction.find_first_not_of("0123456789") == fraction.npos)
        date += "." + fraction;
    auto offset = text(properties, {"offset"});
    return captureTime(date + offset, offset.empty());
}
} // namespace

J captureMetadata(const fs::path &path, const J &header, const J &fileStamp) {
    auto nanos = fileStamp[3].get<int64_t>();
    time_t seconds = nanos / 1000000000;
    int64_t remainder = nanos % 1000000000;
    if (remainder < 0) {
        --seconds;
        remainder += 1000000000;
    }
    auto digits = std::to_string(remainder);
    CaptureTime timestamp{seconds, "." + std::string(9 - digits.size(), '0') + digits};
    std::string source = "modified";
    for (auto key : {"DATE-OBS", "DATE-EXP"}) {
        auto parsed = captureTime(text(header, {key}));
        if (parsed) {
            timestamp = *parsed;
            source = "fits";
            break;
        }
    }
    auto device = text(header, {"TELESCOP", "INSTRUME", "CREATOR"});
    auto exposure = text(header, {"EXPTIME", "EXPOSURE"});
    if (photo(path) && (source == "modified" || device.empty() || exposure.empty())) {
        const auto properties = photoProperties(path);
        if (source == "modified") {
            if (auto parsed = exifTime(properties)) {
                timestamp = *parsed;
                source = text(properties, {"offset"}).empty() ? "exif-local" : "exif";
            }
        }
        if (device.empty())
            device = text(properties, {"model"});
        if (exposure.empty())
            exposure = text(properties, {"exposure"});
    }
    if (source == "modified") {
        auto parsed = filenameTime(path);
        if (parsed) {
            timestamp = *parsed;
            source = "filename";
        }
    }
    auto captured = timestamp.formatted();
    // CREATOR often identifies stacking software; prefer observing equipment.
    static const std::regex prefix("^ZWO\\s+");
    device = trim(std::regex_replace(device, prefix, ""));
    return {{"capturedAt", captured},
            {"captureDate", captured.substr(0, 10)},
            {"captureTimestamp", timestamp.timestamp()},
            {"captureTimeSource", source},
            {"device", device.empty() ? "未知设备" : device},
            {"filter", text(header, {"FILTER"})},
            {"exposure", exposure}};
}
} // namespace astro
