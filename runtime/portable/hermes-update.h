#pragma once
#include <cstdint>
#include <optional>
#include <string>

class HermesUpdate {
 public:
  std::optional<std::string> select(const std::string &storage);
  void confirm();

 private:
  std::string directory, runtime, publicKey, trial;
  uint64_t verify(const std::string &bytes) const;
  uint64_t activeVersion() const;
};
