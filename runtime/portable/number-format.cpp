#include <jsi/jsi.h>
#include <unicode/numfmt.h>
#include <unicode/fpositer.h>
#include <unicode/ucurr.h>
#include <algorithm>
#include <cmath>
#include <memory>
#include <vector>

namespace jsi = facebook::jsi;
namespace {
const char *partType(int field, double number) {
  switch (field) {
    case UNUM_INTEGER_FIELD: return std::isnan(number) ? "nan" : std::isinf(number) ? "infinity" : "integer";
    case UNUM_GROUPING_SEPARATOR_FIELD: return "group";
    case UNUM_DECIMAL_SEPARATOR_FIELD: return "decimal";
    case UNUM_FRACTION_FIELD: return "fraction";
    case UNUM_CURRENCY_FIELD: return "currency";
    case UNUM_PERCENT_FIELD: return "percentSign";
    case UNUM_SIGN_FIELD: return std::signbit(number) ? "minusSign" : "plusSign";
    default: return "literal";
  }
}

jsi::Value format(jsi::Runtime &rt, const icu::NumberFormat &fmt, const jsi::Value &input, bool parts) {
  UErrorCode error = U_ZERO_ERROR;
  icu::FieldPositionIterator fields;
  icu::UnicodeString text;
  double number;
  if (input.isString()) {
    auto decimal = input.asString(rt).utf8(rt);
    number = decimal.starts_with('-') ? -1 : 1;
    fmt.format(icu::StringPiece(decimal), text, parts ? &fields : nullptr, error);
  } else {
    number = input.asNumber();
    fmt.format(number, text, parts ? &fields : nullptr, error);
  }
  if (U_FAILURE(error)) throw jsi::JSError(rt, u_errorName(error));
  int size = text.length();
  if (!parts) return jsi::String::createFromUtf16(rt, text.getBuffer(), size);
  std::vector<int> tags(size, -1);
  icu::FieldPosition position;
  while (fields.next(position)) {
    int field = position.getField();
    for (int i = position.getBeginIndex(); i < position.getEndIndex(); ++i)
      if (tags[i] == -1 || field != UNUM_INTEGER_FIELD) tags[i] = field;
  }
  std::vector<jsi::Object> values;
  for (int i = 0, end; i < size; i = end) {
    end = i + 1;
    while (end < size && tags[i] == tags[end]) ++end;
    auto &part = values.emplace_back(rt);
    part.setProperty(rt, "type", jsi::String::createFromAscii(rt, partType(tags[i], number)));
    part.setProperty(rt, "value", jsi::String::createFromUtf16(rt, text.getBuffer() + i, end - i));
  }
  jsi::Array result(rt, values.size());
  for (size_t i = 0; i < values.size(); ++i) result.setValueAtIndex(rt, i, std::move(values[i]));
  return result;
}

jsi::Value create(jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) {
  if (count != 1) throw jsi::JSError(rt, "Expected number format options");
  auto opts = args[0].asObject(rt);
  auto string = [&](const char *key) { return opts.getProperty(rt, key).asString(rt).utf8(rt); };
  auto locale = string("locale"), style = string("style");
  auto kind = style == "percent" ? UNUM_PERCENT : UNUM_DECIMAL;
  if (style == "currency") {
    auto display = string("currencyDisplay");
    kind = display == "code" ? UNUM_CURRENCY_ISO : display == "name" ? UNUM_CURRENCY_PLURAL : UNUM_CURRENCY;
  }
  UErrorCode error = U_ZERO_ERROR;
  auto language = icu::Locale::forLanguageTag(locale, error);
  std::shared_ptr<icu::NumberFormat> fmt(icu::NumberFormat::createInstance(language, kind, error));
  if (U_FAILURE(error)) throw jsi::JSError(rt, u_errorName(error));
  int digits = 0;
  if (style == "currency") {
    auto currency = opts.getProperty(rt, "currency").asString(rt).utf16(rt);
    fmt->setCurrency(currency.c_str(), error);
    digits = ucurr_getDefaultFractionDigits(currency.c_str(), &error);
    if (U_FAILURE(error)) throw jsi::JSError(rt, u_errorName(error));
  }
  fmt->setMinimumIntegerDigits(opts.getProperty(rt, "minimumIntegerDigits").asNumber());
  fmt->setGroupingUsed(opts.getProperty(rt, "useGrouping").getBool());
  fmt->setRoundingMode(icu::NumberFormat::kRoundHalfUp);
  auto min = opts.getProperty(rt, "minimumFractionDigits"), max = opts.getProperty(rt, "maximumFractionDigits");
  int low = min.isUndefined() ? (max.isUndefined() ? digits : std::min(digits, int(max.asNumber()))) : min.asNumber();
  int high = max.isUndefined() ? std::max(low, style == "decimal" ? 3 : digits) : max.asNumber();
  fmt->setMinimumFractionDigits(low);
  fmt->setMaximumFractionDigits(high);
  opts.setProperty(rt, "minimumFractionDigits", low);
  opts.setProperty(rt, "maximumFractionDigits", high);
  return jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, "format"), 2,
      [fmt](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *values, size_t n) {
        if (n != 2) throw jsi::JSError(runtime, "Expected number and parts flag");
        return format(runtime, *fmt, values[0], values[1].getBool());
      });
}
}

void installNumberFormat(jsi::Runtime &rt) {
  auto name = jsi::PropNameID::forAscii(rt, "__unikitNumberFormat");
  rt.global().setProperty(rt, "__unikitNumberFormat", jsi::Function::createFromHostFunction(rt, name, 1, create));
}
