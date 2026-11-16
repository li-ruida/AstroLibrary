#include "core.hpp"
#include <list>
#include <sqlite3.h>
#include <sys/stat.h>
#include <unistd.h>
#include <zlib.h>
namespace astro {
// The on-disk envelope remains readable, but algorithm changes must not reuse
// samples or previews generated with old decoding/display semantics.
static constexpr int headerVersion = 2, sampleVersion = 3, renderVersion = 3;
static void be32(Bytes &b, uint32_t v) {
    for (int i = 24; i >= 0; i -= 8)
        b += char(v >> i);
}
static uint32_t get32(const char *p) {
    uint32_t n = 0;
    for (int i = 0; i < 4; i++)
        n = (n << 8) | (unsigned char)p[i];
    return n;
}
static Bytes compress(const Bytes &b, int level) {
    uLongf n = compressBound(b.size());
    Bytes out(n, 0);
    require(compress2((Bytef *)out.data(), &n, (const Bytef *)b.data(), b.size(), level) == Z_OK, "压缩失败");
    out.resize(n);
    return out;
}
static Bytes encodeSample(const Sample &s) {
    Bytes meta = J::array({s.w, s.h, s.c, s.header, s.bitpix}).dump();
    Bytes out;
    be32(out, meta.size());
    out += meta;
    out += compress(Bytes((const char *)s.values.data(), s.values.size() * 8), 1);
    return out;
}
static Sample decodeSample(const Bytes &b) {
    require(b.size() >= 4, "缓存无效");
    size_t n = get32(b.data());
    require(n <= 1000000 && n + 4 < b.size(), "缓存无效");
    auto j = J::parse(b.substr(4, n));
    Sample s;
    s.w = j.at(0);
    s.h = j.at(1);
    s.c = j.at(2);
    s.header = j.at(3);
    s.bitpix = j.at(4);
    require(s.w > 0 && s.w <= 960 && s.h > 0 && s.h <= 960 && (s.c == 1 || s.c == 3) && s.header.is_object(),
            "缓存无效");
    s.values.resize(size_t(s.w) * s.h * s.c);
    uLongf bytes = s.values.size() * 8;
    require(uncompress((Bytef *)s.values.data(), &bytes, (const Bytef *)b.data() + n + 4, b.size() - n - 4) ==
                    Z_OK &&
                bytes == s.values.size() * 8,
            "缓存损坏");
    return s;
}
struct FitsCache::Impl {
    fs::path root;
    sqlite3 *db = nullptr;
    std::mutex mutex;
    std::mutex statusMutex;
    J status;
    std::string generation = randomToken();
    double retry = 0;
    std::list<std::pair<std::string, Bytes>> previews;
    std::list<std::pair<std::string, Sample>> samples;
    std::map<std::string, J> headers;
    size_t memory = 0;
    int dataVersion = -1;
    bool totalsValid = false;
    int64_t diskEntries = 0, diskBytes = 0;
    explicit Impl(fs::path p) : root(p) {
        status = {{"entries", 0},          {"bytes", 0},
                  {"memoryBytes", 0},      {"limitBytes", int64_t(2) * 1024 * 1024 * 1024},
                  {"path", root.string()}, {"error", ""}};
    }
    ~Impl() {
        if (db)
            sqlite3_close(db);
    }
    void sql(const char *s) {
        char *err = nullptr;
        int rc = sqlite3_exec(db, s, nullptr, nullptr, &err);
        std::string message = err ? err : "SQLite 错误";
        sqlite3_free(err);
        require(rc == SQLITE_OK, message);
    }
    void fail(const std::exception &e) {
        std::lock_guard l(statusMutex);
        status["error"] = e.what();
        retry = now() + 60;
        totalsValid = false;
        if (db) {
            sqlite3_close(db);
            db = nullptr;
        }
    }
    bool open() {
        if (db)
            return true;
        if (now() < retry)
            return false;
        try {
            require(!fs::is_symlink(root), "缓存目录不能为符号链接");
            require(fs::is_directory(root.parent_path()), "缓存目录的父目录不存在");
            fs::create_directories(root);
            chmod(root.c_str(), 0700);
            auto path = root / "fits-v1.sqlite3";
            for (auto suffix : {"", "-wal", "-shm", "-journal"})
                require(!fs::is_symlink(path.string() + suffix), "缓存数据库不能为符号链接");
            require(sqlite3_open_v2(path.c_str(), &db,
                                    SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX,
                                    nullptr) == SQLITE_OK,
                    "无法打开缓存数据库");
            sqlite3_busy_timeout(db, 2000);
            chmod(path.c_str(), 0600);
            sql("PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA "
                "wal_autocheckpoint=64; CREATE TABLE IF NOT EXISTS entries(key TEXT PRIMARY KEY,kind TEXT "
                "NOT NULL,value BLOB NOT NULL,checksum TEXT NOT NULL,size INTEGER NOT NULL,touched REAL NOT "
                "NULL); CREATE INDEX IF NOT EXISTS cache_lru ON entries(touched);");
            std::lock_guard l(statusMutex);
            status["error"] = "";
            totalsValid = false;
            return true;
        } catch (const std::exception &e) {
            fail(e);
            return false;
        }
    }
    Bytes get(const std::string &key, const char *kind) {
        if (!open())
            return "";
        sqlite3_stmt *q = nullptr;
        Bytes b;
        if (sqlite3_prepare_v2(db, "SELECT value,checksum FROM entries WHERE key=? AND kind=?", -1, &q,
                               nullptr) == SQLITE_OK) {
            sqlite3_bind_text(q, 1, key.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(q, 2, kind, -1, SQLITE_STATIC);
            if (sqlite3_step(q) == SQLITE_ROW) {
                int n = sqlite3_column_bytes(q, 0);
                if (n > 0 && n < 32 * 1024 * 1024) {
                    b.assign((const char *)sqlite3_column_blob(q, 0), n);
                    auto sum = (const char *)sqlite3_column_text(q, 1);
                    if (!sum || sha256(b) != sum)
                        b.clear();
                }
            }
        }
        sqlite3_finalize(q);
        if (!b.empty()) {
            sqlite3_prepare_v2(db, "UPDATE entries SET touched=? WHERE key=? AND touched<?", -1, &q, nullptr);
            sqlite3_bind_double(q, 1, now());
            sqlite3_bind_text(q, 2, key.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_double(q, 3, now() - 30);
            sqlite3_step(q);
            sqlite3_finalize(q);
        }
        return b;
    }
    void refreshTotals() {
        sqlite3_stmt *q = nullptr;
        int version = 0;
        int rc = sqlite3_prepare_v2(db, "PRAGMA data_version", -1, &q, nullptr);
        if (rc == SQLITE_OK)
            rc = sqlite3_step(q);
        if (rc == SQLITE_ROW)
            version = sqlite3_column_int(q, 0);
        sqlite3_finalize(q);
        require(rc == SQLITE_ROW, "无法读取缓存版本");
        if (totalsValid && version == dataVersion)
            return;
        q = nullptr;
        rc = sqlite3_prepare_v2(db, "SELECT count(*),coalesce(sum(size),0) FROM entries", -1, &q, nullptr);
        if (rc == SQLITE_OK)
            rc = sqlite3_step(q);
        if (rc == SQLITE_ROW) {
            diskEntries = sqlite3_column_int64(q, 0);
            diskBytes = sqlite3_column_int64(q, 1);
        }
        sqlite3_finalize(q);
        require(rc == SQLITE_ROW, "无法读取缓存占用");
        dataVersion = version;
        totalsValid = true;
    }
    void put(const std::string &key, const char *kind, const Bytes &b) {
        if (!open())
            return;
        sqlite3_stmt *q = nullptr;
        try {
            // Serialize accounting with other App/CLI writers. data_version
            // invalidates local totals when another SQLite connection commits.
            sql("BEGIN IMMEDIATE");
            refreshTotals();
            require(sqlite3_prepare_v2(db, "SELECT size FROM entries WHERE key=?", -1, &q, nullptr) ==
                        SQLITE_OK,
                    "无法读取旧缓存占用");
            sqlite3_bind_text(q, 1, key.c_str(), -1, SQLITE_TRANSIENT);
            int rc = sqlite3_step(q);
            require(rc == SQLITE_ROW || rc == SQLITE_DONE, "无法读取旧缓存占用");
            bool replacing = rc == SQLITE_ROW;
            int64_t oldBytes = replacing ? sqlite3_column_int64(q, 0) : 0;
            sqlite3_finalize(q);
            q = nullptr;
            require(sqlite3_prepare_v2(db, "INSERT OR REPLACE INTO entries VALUES(?,?,?,?,?,?)", -1, &q,
                                       nullptr) == SQLITE_OK,
                    "缓存准备写入失败");
            auto sum = sha256(b);
            sqlite3_bind_text(q, 1, key.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(q, 2, kind, -1, SQLITE_STATIC);
            sqlite3_bind_blob(q, 3, b.data(), (int)b.size(), SQLITE_TRANSIENT);
            sqlite3_bind_text(q, 4, sum.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_int64(q, 5, b.size());
            sqlite3_bind_double(q, 6, now());
            rc = sqlite3_step(q);
            sqlite3_finalize(q);
            q = nullptr;
            require(rc == SQLITE_DONE, "缓存写入失败");
            diskEntries += replacing ? 0 : 1;
            diskBytes += int64_t(b.size()) - oldBytes;
            std::vector<std::pair<std::string, int64_t>> victims;
            if (diskBytes > 2147483648LL) {
                require(sqlite3_prepare_v2(db, "SELECT key,size FROM entries ORDER BY touched ASC", -1, &q,
                                           nullptr) == SQLITE_OK,
                        "无法选择待淘汰缓存");
                int64_t remaining = diskBytes;
                while (remaining > 2147483648LL && (rc = sqlite3_step(q)) == SQLITE_ROW) {
                    auto victim = std::string((const char *)sqlite3_column_text(q, 0));
                    int64_t size = sqlite3_column_int64(q, 1);
                    victims.emplace_back(std::move(victim), size);
                    remaining -= size;
                }
                require(remaining <= 2147483648LL, "缓存容量淘汰失败");
                sqlite3_finalize(q);
                q = nullptr;
                require(sqlite3_prepare_v2(db, "DELETE FROM entries WHERE key=?", -1, &q, nullptr) ==
                            SQLITE_OK,
                        "无法淘汰缓存");
                for (const auto &[victim, size] : victims) {
                    sqlite3_reset(q);
                    sqlite3_bind_text(q, 1, victim.c_str(), -1, SQLITE_TRANSIENT);
                    require(sqlite3_step(q) == SQLITE_DONE, "缓存淘汰失败");
                    diskEntries--;
                    diskBytes -= size;
                }
                sqlite3_finalize(q);
                q = nullptr;
            }
            sql("COMMIT");
            if (!victims.empty())
                sql("PRAGMA incremental_vacuum(64)");
        } catch (const std::exception &e) {
            sqlite3_finalize(q);
            sqlite3_exec(db, "ROLLBACK", nullptr, nullptr, nullptr);
            fail(e);
        }
    }
    void updateInfo() {
        size_t bytes = 0;
        for (auto &x : previews)
            bytes += x.second.size();
        for (auto &x : samples)
            bytes += x.second.values.size() * 8;
        if (db) {
            try {
                refreshTotals();
            } catch (const std::exception &e) {
                fail(e);
            }
        }
        std::lock_guard l(statusMutex);
        status["memoryBytes"] = bytes;
        if (totalsValid) {
            status["entries"] = diskEntries;
            status["bytes"] = diskBytes;
        }
    }
};
FitsCache::FitsCache(fs::path root) : impl(new Impl(root)) {
    std::lock_guard l(impl->mutex);
    impl->open();
    impl->updateInfo();
}
FitsCache::~FitsCache() = default;
static std::string cacheKey(const char *kind, const J &identity) {
    return sha256(J::array({kind, identity}).dump(-1, ' ', true));
}
static J sourceKey(const fs::path &p) {
    auto a = stamp(p);
    J key = J::array({normalized(p).string()});
    for (auto &v : a)
        key.push_back(v);
    return key;
}
J FitsCache::header(const fs::path &p) {
    std::lock_guard l(impl->mutex);
    auto sk = sourceKey(p);
    auto key = cacheKey("header", J::array({headerVersion, sk}));
    auto i = impl->headers.find(key);
    if (i != impl->headers.end())
        return i->second;
    J h;
    auto b = impl->get(key, "header");
    try {
        if (!b.empty())
            h = J::parse(b);
    } catch (...) {
    }
    if (!h.is_object()) {
        h = fitsHeader(p);
        if (!h.empty() && sourceKey(p) == sk)
            impl->put(key, "header", h.dump());
    }
    if (!h.empty()) {
        if (impl->headers.size() >= 4096)
            impl->headers.erase(impl->headers.begin());
        impl->headers[key] = h;
    }
    return h;
}
Bytes FitsCache::preview(const fs::path &p, Options o) {
    o.validate();
    std::lock_guard l(impl->mutex);
    auto sk = sourceKey(p);
    auto pk = cacheKey("png", J::array({sampleVersion, renderVersion, sk, o.json()}));
    for (auto it = impl->previews.begin(); it != impl->previews.end(); ++it)
        if (it->first == pk) {
            impl->previews.splice(impl->previews.begin(), impl->previews, it);
            return impl->previews.front().second;
        }
    auto b = impl->get(pk, "png");
    if (b.size() < 8 || b.substr(0, 8) != Bytes("\x89PNG\r\n\x1a\n", 8)) {
        auto key = cacheKey("sample", J::array({sampleVersion, sk}));
        auto it =
            std::find_if(impl->samples.begin(), impl->samples.end(), [&](auto &s) { return s.first == key; });
        if (it == impl->samples.end()) {
            Sample s;
            try {
                s = decodeSample(impl->get(key, "sample"));
            } catch (...) {
                s = sampleFits(p);
                require(sourceKey(p) == sk, "FIT 文件正在变化，请稍后重试");
                impl->put(key, "sample", encodeSample(s));
            }
            impl->samples.push_front({key, std::move(s)});
        } else
            impl->samples.splice(impl->samples.begin(), impl->samples, it);
        b = renderSample(impl->samples.front().second, o);
        impl->put(pk, "png", b);
    }
    impl->previews.push_front({pk, b});
    size_t total = 0;
    for (auto it = impl->previews.begin(); it != impl->previews.end();) {
        total += it->second.size();
        if (total > 32 * 1024 * 1024 || std::distance(impl->previews.begin(), it) >= 128)
            it = impl->previews.erase(it);
        else
            ++it;
    }
    total = 0;
    for (auto it = impl->samples.begin(); it != impl->samples.end();) {
        total += it->second.values.size() * 8;
        if (total > 48 * 1024 * 1024 || std::distance(impl->samples.begin(), it) >= 8)
            it = impl->samples.erase(it);
        else
            ++it;
    }
    impl->updateInfo();
    return b;
}
J FitsCache::info() {
    if (impl->mutex.try_lock()) {
        impl->updateInfo();
        impl->mutex.unlock();
    }
    std::lock_guard l(impl->statusMutex);
    return impl->status;
}
void FitsCache::clear() {
    std::lock_guard l(impl->mutex);
    require(impl->open(), "缓存目录不可用");
    impl->totalsValid = false;
    impl->sql("DELETE FROM entries; PRAGMA wal_checkpoint(TRUNCATE); PRAGMA incremental_vacuum;");
    impl->previews.clear();
    impl->samples.clear();
    impl->headers.clear();
    impl->generation = randomToken();
    impl->updateInfo();
}
std::string FitsCache::etag(const fs::path &p, Options o) {
    o.validate();
    std::string gen;
    {
        std::lock_guard l(impl->mutex);
        gen = impl->generation;
    }
    return "\"" + cacheKey("etag", J::array({gen, sampleVersion, renderVersion, sourceKey(p), o.json()})) +
           "\"";
}
} // namespace astro
