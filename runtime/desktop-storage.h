#pragma once
#include <sqlite3.h>
#include <cstring>
#include <optional>
#include <thread>
#include <vector>

class Storage final : public TurboModule {
  enum class Operation { Get, Set, Remove, Keys, Clear };
  struct Failure : std::runtime_error {
    using std::runtime_error::runtime_error;
  };
  jsi::Runtime *const owner;
  const std::thread::id thread = std::this_thread::get_id();
  std::unique_ptr<sqlite3, decltype(&sqlite3_close_v2)> db{nullptr, sqlite3_close_v2};

  static void check(int rc) {
    if (rc != SQLITE_OK)
      throw Failure(sqlite3_errstr(rc));
  }
  void execute(const char *sql) { check(sqlite3_exec(db.get(), sql, nullptr, nullptr, nullptr)); }
  auto prepare(const char *sql) {
    sqlite3_stmt *raw = nullptr;
    check(sqlite3_prepare_v2(db.get(), sql, -1, &raw, nullptr));
    return std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)>(raw, sqlite3_finalize);
  }
  void transaction(auto body) {
    execute("BEGIN");
    try {
      body();
      execute("COMMIT");
    } catch (...) {
      if (!sqlite3_get_autocommit(db.get()))
        execute("ROLLBACK");
      throw;
    }
  }
  static std::string encode(jsi::Runtime &rt, const jsi::Value &item) {
    if (!item.isString())
      throw Failure{"Expected a storage string"};
    auto source = item.asString(rt);
    if (!jsi::String::strictEquals(rt, source, jsi::String::createFromUtf16(rt, source.utf16(rt))))
      throw Failure{"Invalid storage string"};
    return source.utf8(rt);
  }
  static std::u16string column(sqlite3_stmt *stmt) {
    auto text = sqlite3_column_text16(stmt, 0);
    if (!text)
      throw Failure{"Storage read failed"};
    auto bytes = sqlite3_column_bytes16(stmt, 0);
    if (bytes < 0 || bytes % sizeof(char16_t))
      throw Failure{"Invalid storage string length"};
    std::u16string value(bytes / sizeof(char16_t), u'\0');
    std::memcpy(value.data(), text, bytes);
    return value;
  }
  static void bindText(sqlite3_stmt *stmt, int index, const std::string &value) {
    check(sqlite3_bind_text64(stmt, index, value.data(), value.size(), SQLITE_TRANSIENT, SQLITE_UTF8));
  }
  jsi::Array allKeys(jsi::Runtime &rt, const std::optional<std::string> &name) {
    std::vector<std::u16string> keys;
    transaction([&] {
      auto stmt = prepare(name ? "SELECT key FROM named_entries WHERE db=?" : "SELECT key FROM entries");
      if (name) bindText(stmt.get(), 1, *name);
      int rc;
      while ((rc = sqlite3_step(stmt.get())) == SQLITE_ROW)
        keys.push_back(column(stmt.get()));
      if (rc != SQLITE_DONE)
        check(rc);
    });
    jsi::Array result(rt, keys.size());
    for (size_t i = 0; i < keys.size(); ++i)
      result.setValueAtIndex(rt, i, jsi::String::createFromUtf16(rt, keys[i]));
    return result;
  }
  jsi::Value batch(jsi::Runtime &rt, const jsi::Array &items, Operation op, const std::optional<std::string> &name) {
    struct Read {
      jsi::Value key;
      std::optional<std::u16string> value;
    };
    std::vector<std::string> keys, values;
    std::vector<Read> reads;
    const auto size = items.size(rt);
    for (size_t i = 0; i < size; ++i) {
      auto item = items.getValueAtIndex(rt, i);
      if (op == Operation::Set) {
        auto pair = item.asObject(rt).asArray(rt);
        if (pair.size(rt) != 2)
          throw Failure{"Expected key and value"};
        keys.push_back(encode(rt, pair.getValueAtIndex(rt, 0)));
        values.push_back(encode(rt, pair.getValueAtIndex(rt, 1)));
      } else {
        keys.push_back(encode(rt, item));
        if (op == Operation::Get)
          reads.push_back({std::move(item), std::nullopt});
      }
    }
    if (op == Operation::Remove && keys.empty())
      return jsi::Value::undefined();
    transaction([&] {
      const char *sql = op == Operation::Get ? "SELECT value FROM entries WHERE key=?"
                      : op == Operation::Set ? "INSERT OR REPLACE INTO entries(key,value) VALUES (?,?)"
                                             : "DELETE FROM entries WHERE key=?";
      if (name) sql = op == Operation::Get ? "SELECT value FROM named_entries WHERE key=? AND db=?"
                    : op == Operation::Set ? "INSERT OR REPLACE INTO named_entries(key,value,db) VALUES (?,?,?)"
                                           : "DELETE FROM named_entries WHERE key=? AND db=?";
      auto stmt = prepare(sql);
      if (name) bindText(stmt.get(), op == Operation::Set ? 3 : 2, *name);
      for (size_t i = 0; i < size; ++i) {
        bindText(stmt.get(), 1, keys[i]);
        if (op == Operation::Set)
          bindText(stmt.get(), 2, values[i]);
        int rc = sqlite3_step(stmt.get());
        if (op == Operation::Get && rc == SQLITE_ROW)
          reads[i].value = column(stmt.get());
        else if (rc != SQLITE_DONE)
          check(rc);
        check(sqlite3_reset(stmt.get()));
      }
    });
    if (op != Operation::Get)
      return jsi::Value::undefined();
    jsi::Array rows(rt, size);
    for (size_t i = 0; i < size; ++i) {
      auto &[key, text] = reads[i];
      jsi::Value value = jsi::Value::null();
      if (text)
        value = jsi::String::createFromUtf16(rt, *text);
      rows.setValueAtIndex(rt, i, jsi::Array::createWithElements(rt, std::move(key), std::move(value)));
    }
    return rows;
  }
  template <Operation op, bool named = false> static MethodMetadata method() {
    constexpr bool batch = op != Operation::Keys && op != Operation::Clear;
    constexpr size_t arity = (batch ? 2 : 1) + named;
    return {arity, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *args, size_t count) {
      auto &storage = static_cast<Storage &>(module);
      if (&rt != storage.owner || std::this_thread::get_id() != storage.thread)
        throw jsi::JSError(rt, "Storage requires the RN runtime");
      if (count != arity)
        throw jsi::JSError(rt, batch ? "Expected batch and callback" : "Expected callback");
      auto callback = args[arity - 1].asObject(rt).asFunction(rt);
      jsi::Value result;
      std::string message;
      try {
        std::optional<std::string> name;
        if constexpr (named) name = encode(rt, args[0]);
        if constexpr (op == Operation::Clear) {
          storage.transaction([&] {
            if (!name) return storage.execute("DELETE FROM entries");
            auto stmt = storage.prepare("DELETE FROM named_entries WHERE db=?");
            bindText(stmt.get(), 1, *name);
            int rc = sqlite3_step(stmt.get());
            if (rc != SQLITE_DONE) check(rc);
          });
        } else if constexpr (op == Operation::Keys)
          result = storage.allKeys(rt, name);
        else
          result = storage.batch(rt, args[named ? 1 : 0].asObject(rt).asArray(rt), op, name);
      } catch (const Failure &e) {
        message = e.what();
      } catch (const jsi::JSIException &) {
        message = "Invalid storage arguments";
      } catch (const std::exception &) {
        message = "Storage operation failed";
      }
      if (!message.empty()) {
        jsi::Object error(rt);
        error.setProperty(rt, "message", jsi::String::createFromUtf8(rt, message));
        if constexpr (batch)
          callback.call(rt, jsi::Array::createWithElements(rt, std::move(error)));
        else
          callback.call(rt, std::move(error));
      } else if constexpr (op == Operation::Get || op == Operation::Keys)
        callback.call(rt, jsi::Value::null(), std::move(result));
      else
        callback.call(rt, jsi::Value::null());
      return jsi::Value::undefined();
    }};
  }

public:
  Storage(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js, const char *path)
      : TurboModule("RNCAsyncStorage", js), owner(&rt) {
    if (!path || !*path)
      throw std::runtime_error("Missing storage path");
    sqlite3 *connection = nullptr;
    auto rc = sqlite3_open_v2(path, &connection,
                              SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW, nullptr);
    db.reset(connection);
    check(rc);
    check(sqlite3_busy_timeout(db.get(), 100));
    execute("CREATE TABLE IF NOT EXISTS entries(key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    execute("CREATE TABLE IF NOT EXISTS named_entries(db TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(db,key))");
    methodMap_["getNamed"] = method<Operation::Get, true>();
    methodMap_["setNamed"] = method<Operation::Set, true>();
    methodMap_["removeNamed"] = method<Operation::Remove, true>();
    methodMap_["keysNamed"] = method<Operation::Keys, true>();
    methodMap_["clearNamed"] = method<Operation::Clear, true>();
    methodMap_["multiGet"] = method<Operation::Get>();
    methodMap_["multiSet"] = method<Operation::Set>();
    methodMap_["multiRemove"] = method<Operation::Remove>();
    methodMap_["getAllKeys"] = method<Operation::Keys>();
    methodMap_["clear"] = method<Operation::Clear>();
  }
};
