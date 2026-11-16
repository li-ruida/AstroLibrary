#include "capture_metadata.hpp"
#include "remote_mapping.hpp"
#include "state.hpp"
#include <regex>
namespace astro {
static std::string normStem(std::string s) {
    s = lower(s);
    s.erase(std::remove(s.begin(), s.end(), ' '), s.end());
    std::replace(s.begin(), s.end(), '-', '_');
    for (std::string suffix : {"_edited", "_edit", "_final", "_修图", "_后期", "_result"})
        if (s.size() >= suffix.size() && s.substr(s.size() - suffix.size()) == suffix)
            s.resize(s.size() - suffix.size());
    return s;
}
static void sortItems(J &items) {
    std::stable_sort(items.begin(), items.end(), [](const J &a, const J &b) {
        return a.at("captureTimestamp") > b.at("captureTimestamp");
    });
}
J State::scanLibrary(const J &s, const std::shared_ptr<FitsCache> &fits) {
    fs::path root = s.at("source").get<std::string>();
    bool merge = s.at("mergeTargets");
    J status = sourceStatus(root), editedStatus = sourceStatus(s.at("editedSource").get<std::string>());
    J result = {
        {"source", root.string()},
        {"items", J::array()},
        {"editedItems", J::array()},
        {"editedByTarget", J::object()},
        {"subCollections", J::object()},
        {"categories", J::array()},
        {"tags", J::array()},
        {"facets",
         {{"targets", J::array()}, {"devices", J::array()}, {"dates", J::array()}, {"tags", J::array()}}},
        {"stats",
         {{"total", 0},
          {"photos", 0},
          {"raw", 0},
          {"subPhotos", 0},
          {"subRaw", 0},
          {"bytes", 0},
          {"editedPhotos", 0},
          {"editedBytes", 0}}},
        {"sourceStatus", status},
        {"editedStatus", editedStatus}};
    std::vector<fs::path> paths;
    if (status["accessible"] == true) {
        try {
            paths = mediaFiles(root);
        } catch (const std::exception &e) {
            result["sourceStatus"]["accessible"] = false;
            result["sourceStatus"]["reason"] = e.what();
        }
    }
    result["sourceStatus"]["mediaCount"] = paths.size();
    std::map<fs::path, J> headers;
    std::map<fs::path, fs::path> pairedHeaders;
    for (auto &p : paths)
        if (raw(p)) {
            try {
                headers[p] = fits->header(p);
                auto identity = p.parent_path() / p.stem();
                auto previous = pairedHeaders.find(identity);
                // Match the real extension spelling (FIT/FITS included). Prefer
                // .fit consistently when both forms exist alongside a photo.
                if (previous == pairedHeaders.end() || lower(p.extension()) == ".fit")
                    pairedHeaders[identity] = p;
            } catch (...) {
            }
        }
    std::map<std::string, int> counts;
    std::map<std::string, std::map<std::string, J>> groups;
    for (auto &p : paths) {
        try {
            auto st = regularStamp(root, p.lexically_relative(root));
            auto rel = p.lexically_relative(root);
            auto [target, sub] = mediaTarget(rel, merge);
            fs::path hp = p;
            if (!raw(p)) {
                auto paired = pairedHeaders.find(p.parent_path() / p.stem());
                if (paired != pairedHeaders.end())
                    hp = paired->second;
            }
            auto h = headers.count(hp) ? headers[hp] : J::object();
            auto id = rel.string();
            std::string kind = raw(p) ? "raw" : "photo";
            J item = {{"id", id},
                      {"name", p.stem().string()},
                      {"category", target},
                      {"kind", kind},
                      {"extension", lower(p.extension()).substr(1)},
                      {"size", st[2]},
                      {"modified", isoTime(st[3].get<int64_t>() / 1e9, false)},
                      {"url", std::string(raw(p) ? "/api/fits-preview/" : "/media/") + urlEncode(id) +
                                  "?v=" + std::to_string(st[3].get<int64_t>())},
                      {"originalUrl", "/media/" + urlEncode(id)},
                      {"isSub", sub}};
            item.update(captureMetadata(p, h, st));
            if (sub) {
                std::string date = item["captureDate"], device = item["device"],
                            groupKey = date + "|" + device;
                auto &g = groups[target][groupKey];
                if (g.is_null())
                    g = {{"id", target + "|" + groupKey},
                         {"date", date},
                         {"device", device},
                         {"folder", rel.parent_path().string()},
                         {"photos", 0},
                         {"raw", 0},
                         {"filters", J::array()},
                         {"items", J::array()}};
                g[kind == "raw" ? "raw" : "photos"] = g[kind == "raw" ? "raw" : "photos"].get<int>() + 1;
                if (item["filter"] != "" && std::find(g["filters"].begin(), g["filters"].end(),
                                                      item["filter"]) == g["filters"].end())
                    g["filters"].push_back(item["filter"]);
                g["items"].push_back(item);
                auto key = kind == "raw" ? "subRaw" : "subPhotos";
                result["stats"][key] = result["stats"][key].get<int>() + 1;
            } else {
                result["items"].push_back(item);
                counts[target]++;
                auto key = kind == "raw" ? "raw" : "photos";
                result["stats"][key] = result["stats"][key].get<int>() + 1;
                result["stats"]["bytes"] = result["stats"]["bytes"].get<int64_t>() + st[2].get<int64_t>();
            }
            result["stats"]["total"] = result["stats"]["total"].get<int>() + 1;
        } catch (const std::exception &e) {
            fprintf(stderr, "Scan skipped: %s\n", e.what());
        }
    }
    sortItems(result["items"]);
    for (auto &[name, count] : counts)
        result["categories"].push_back({{"name", name}, {"count", count}});
    for (auto &[target, buckets] : groups) {
        J c = {{"target", target}, {"photos", 0}, {"raw", 0}, {"groups", J::array()}};
        for (auto it = buckets.rbegin(); it != buckets.rend(); ++it) {
            auto &g = it->second;
            sortItems(g["items"]);
            std::sort(g["filters"].begin(), g["filters"].end());
            c["photos"] = c["photos"].get<int>() + g["photos"].get<int>();
            c["raw"] = c["raw"].get<int>() + g["raw"].get<int>();
            c["groups"].push_back(g);
        }
        result["subCollections"][target] = c;
    }
    if (editedStatus["accessible"] == true) {
        fs::path edited = s["editedSource"].get<std::string>();
        std::map<std::string, std::vector<J>> masters;
        std::set<std::string> targets;
        for (auto &item : result["items"]) {
            targets.insert(item["category"]);
            masters[normStem(item["name"])].push_back(item);
        }
        auto uniqueMaster = [&](const std::string &stem, const std::string &target) -> J {
            auto matches = masters.find(stem);
            if (matches == masters.end())
                return J();
            std::map<fs::path, J> captures;
            for (const auto &item : matches->second) {
                if (!target.empty() && item["category"] != target)
                    continue;
                fs::path id = item["id"].get<std::string>();
                auto key = id.parent_path() / id.stem();
                // A FIT and its JPEG are two versions of the same capture.
                if (!captures.count(key) || item["kind"] == "raw")
                    captures[key] = item;
            }
            return captures.size() == 1 ? captures.begin()->second : J();
        };
        try {
            for (auto &p : mediaFiles(edited)) {
                if (!photo(p))
                    continue;
                try {
                    auto rel = p.lexically_relative(edited);
                    std::string target = "未归类修图";
                    J master;
                    for (const auto &part : rel.parent_path()) {
                        auto name = merge ? canonical(part.string()) : part.string();
                        if (targets.count(name)) {
                            target = name;
                            break;
                        }
                    }
                    auto stem = normStem(p.stem());
                    master = uniqueMaster(stem, target == "未归类修图" ? "" : target);
                    if (master.is_object())
                        target = master["category"];
                    if (target == "未归类修图") {
                        size_t best = 0;
                        auto letterOrDigit = [](char c) {
                            return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
                        };
                        for (auto &t : targets) {
                            auto n = normStem(t);
                            if (n.empty())
                                continue;
                            for (auto at = stem.find(n); at != stem.npos; at = stem.find(n, at + 1)) {
                                bool start = at == 0 || !letterOrDigit(stem[at - 1]);
                                bool end =
                                    at + n.size() == stem.size() || !letterOrDigit(stem[at + n.size()]);
                                if (start && end && n.size() > best) {
                                    best = n.size();
                                    target = t;
                                }
                            }
                        }
                    }
                    if (target == "未归类修图") {
                        auto name = rel.has_parent_path() ? rel.begin()->string() : p.stem().string();
                        target = merge ? canonical(name) : name;
                    }
                    auto st = regularStamp(edited, rel);
                    J item = {{"id", "edited:" + rel.string()},
                              {"name", p.stem().string()},
                              {"category", target},
                              {"kind", "photo"},
                              {"extension", lower(p.extension()).substr(1)},
                              {"size", st[2]},
                              {"modified", isoTime(st[3].get<int64_t>() / 1e9, false)},
                              {"url", "/edited-media/" + urlEncode(rel.string())},
                              {"originalUrl", "/edited-media/" + urlEncode(rel.string())},
                              {"isSub", false},
                              {"isEdited", true},
                              {"masterId", master.is_object() ? master["id"] : J()},
                              {"versionLabel", "精选成片"}};
                    item.update(captureMetadata(p, J::object(), st));
                    if (master.is_object()) {
                        // A copied master's filesystem time is weaker than a photo's recorded date.
                        const auto rank = [](const J &source) {
                            if (source == "modified") return 0;
                            if (source == "filename") return 1;
                            return 2;
                        };
                        if (rank(master["captureTimeSource"]) >= rank(item["captureTimeSource"]))
                            for (auto key : {"capturedAt", "captureDate", "captureTimestamp", "captureTimeSource"})
                                item[key] = master[key];
                        if (master["device"] != "未知设备")
                            item["device"] = master["device"];
                        for (auto key : {"filter", "exposure"})
                            if (master[key] != "")
                                item[key] = master[key];
                    }
                    result["editedItems"].push_back(item);
                    result["stats"]["editedBytes"] =
                        result["stats"]["editedBytes"].get<int64_t>() + st[2].get<int64_t>();
                } catch (...) {
                }
            }
            sortItems(result["editedItems"]);
            result["stats"]["editedPhotos"] = result["editedItems"].size();
            result["editedStatus"]["mediaCount"] = result["editedItems"].size();
        } catch (const std::exception &e) {
            result["editedStatus"]["reason"] = e.what();
        }
    }
    return result;
}
void State::decorate(J &p, const J &s, const J &meta) {
    J records;
    {
        std::lock_guard l(mutex);
        records = mapping["items"];
    }
    auto decorateItem = [&](J &item) {
        bool edited = item.value("isEdited", false);
        std::string scope = s[edited ? "editedSource" : "source"], id = item["id"];
        if (edited && id.rfind("edited:", 0) == 0)
            id = id.substr(7);
        auto key = sha256("[" + J(scope).dump(-1, ' ', true) + ", " + J(id).dump(-1, ' ', true) + "]");
        auto rating = meta["photoRatings"].value(key, J(0));
        if (!rating.is_number_integer() || rating < 0 || rating > 5)
            rating = 0;
        item["rating"] = rating;
        item["ratingScope"] = scope;
        item["tags"] = meta["targetTags"].value(canonical(item["category"]), J::array());
        auto record = records.value(item["id"].get<std::string>(), J::object());
        if (!record.empty() && record.value("accountId", J()) == s["r2"]["accountId"] &&
            record.value("bucket", J()) == s["r2"]["bucket"]) {
            try {
                auto st = regularStamp(scope, id);
                if (record.value("fingerprint", "") == r2PreviewFingerprint(fs::path(scope) / id, st)) {
                    item["remoteUri"] = record.value("remoteUri", "");
                    item["publicUri"] = record.value("publicUri", "");
                    item["remoteUploadedAt"] = record.value("uploadedAt", "");
                }
            } catch (...) {
                // An old mapping is not evidence that a missing/replaced file
                // has been uploaded. Keep browsing available without its link.
            }
        }
    };
    for (auto &i : p["items"])
        decorateItem(i);
    for (auto &c : p["subCollections"])
        for (auto &g : c["groups"])
            if (g.contains("items"))
                for (auto &i : g["items"])
                    decorateItem(i);
    p["editedByTarget"] = J::object();
    for (auto &i : p["editedItems"]) {
        decorateItem(i);
        auto target = i["category"].get<std::string>();
        if (!p["editedByTarget"].contains(target))
            p["editedByTarget"][target] = J::array();
        p["editedByTarget"][target].push_back(i);
    }
    std::set<std::string> tags;
    for (auto &list : meta["targetTags"])
        for (auto &t : list)
            if (t.is_string())
                tags.insert(t);
    p["tags"] = tags;
    std::map<std::string, std::map<std::string, int>> counts;
    for (auto &i : p["items"]) {
        for (auto [facet, field] :
             {std::pair{"targets", "category"}, {"devices", "device"}, {"dates", "captureDate"}}) {
            auto v = i.value(field, std::string());
            counts[facet][v.empty() ? "未知" : v]++;
        }
        for (auto &tag : i["tags"])
            counts["tags"][tag.get<std::string>()]++;
    }
    for (auto facet : {"targets", "devices", "dates", "tags"}) {
        p["facets"][facet] = J::array();
        for (auto &[value, count] : counts[facet])
            p["facets"][facet].push_back({{"value", value}, {"count", count}});
    }
    p["targetWorkflow"] = meta["targetWorkflow"];
}
// Project directly from the scan result: copying all SUB frames and then
// erasing them makes even a cache hit scale with the size of the whole library.
static J summarizeLibrary(const J &source) {
    J summary = J::object();
    for (auto it = source.begin(); it != source.end(); ++it)
        if (it.key() != "subCollections")
            summary[it.key()] = it.value();
    summary["subCollections"] = J::object();
    for (auto it = source.at("subCollections").begin(); it != source.at("subCollections").end(); ++it) {
        J collection = J::object();
        for (auto field = it.value().begin(); field != it.value().end(); ++field)
            if (field.key() != "groups")
                collection[field.key()] = field.value();
        collection["groups"] = J::array();
        for (const auto &group : it.value().at("groups")) {
            J brief = J::object();
            for (auto field = group.begin(); field != group.end(); ++field)
                if (field.key() != "items")
                    brief[field.key()] = field.value();
            collection["groups"].push_back(std::move(brief));
        }
        summary["subCollections"][it.key()] = std::move(collection);
    }
    return summary;
}
J State::libraryView(bool refresh, bool full, const std::string &subTarget) {
    J s, meta;
    std::shared_ptr<FitsCache> fits;
    {
        std::lock_guard l(mutex);
        s = settings;
        meta = catalog;
        fits = cache;
    }
    auto key = J::array({s["source"], s["editedSource"], s["mergeTargets"]}).dump();
    J p, scanInfo;
    bool cached;
    {
        std::lock_guard l(libraryMutex);
        cached = !refresh && !libraryCache.is_null() && libraryKey == key && now() - libraryAt < 20;
        if (!cached) {
            double start = now();
            libraryCache = scanLibrary(s, fits);
            librarySummary = summarizeLibrary(libraryCache);
            libraryKey = key;
            libraryAt = now();
            scan = {{"lastScanAt", isoTime(now())}, {"durationMs", int((now() - start) * 1000)}};
        }
        if (subTarget.empty())
            p = full ? libraryCache : librarySummary;
        else {
            require(libraryCache["subCollections"].contains(subTarget), "未找到对应的 SUB 集合");
            p = {{"items", J::array()},
                 {"editedItems", J::array()},
                 {"subCollections", {{subTarget, libraryCache["subCollections"][subTarget]}}}};
        }
        scanInfo = scan;
    }
    decorate(p, s, meta);
    if (!cached && s["r2"]["enabled"] == true && s["r2"]["autoUpload"] == true)
        try {
            syncR2();
        } catch (...) {
        }
    if (!subTarget.empty())
        return {{"ok", true}, {"collection", std::move(p["subCollections"][subTarget])}};
    p["scan"] = scanInfo;
    p["scan"]["cached"] = cached;
    p["settings"] = settingsPayload();
    return p;
}
J State::library(bool refresh, bool full) { return libraryView(refresh, full, ""); }
J State::subCollection(const std::string &target) {
    require(!target.empty(), "目标不能为空");
    return libraryView(false, false, target);
}
} // namespace astro
