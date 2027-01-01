import Foundation

public struct UniKitSwiftError: Error, LocalizedError {
  public let message: String
  public init(_ message: String) { self.message = message }
  public var errorDescription: String? { message }
}

public final class UniKitSwiftModule {
  public let name: String
  private var handlers: [String: ([String: Any]) throws -> Any?] = [:]
  private var asyncNames: Set<String> = []

  public init(name: String) {
    self.name = name
  }

  public func method(_ methodName: String, _ handler: @escaping ([String: Any]) throws -> Any?) {
    handlers[methodName] = handler
  }

  public func asyncMethod(_ methodName: String, _ handler: @escaping ([String: Any]) throws -> Any?) {
    handlers[methodName] = handler
    asyncNames.insert(methodName)
  }

  fileprivate func manifestPayload() -> [String: Any] {
    [
      "name": name,
      "methods": Array(handlers.keys).sorted(),
      "asyncMethods": Array(asyncNames).sorted(),
    ]
  }

  fileprivate func invoke(_ methodName: String, args: [String: Any]) -> [String: Any] {
    guard let handler = handlers[methodName] else {
      return ["ok": false, "error": "Unknown Swift method: \(name).\(methodName)"]
    }
    do {
      let value = try handler(args)
      return ["ok": true, "value": value ?? NSNull()]
    } catch {
      return ["ok": false, "error": error.localizedDescription]
    }
  }
}

private final class UniKitRegistryHolder {
  static let shared = UniKitRegistryHolder()
  let module: UniKitSwiftModule
  private init() {
    module = unikitRegisterSwiftModule()
  }
}

private func encodeJSON(_ object: [String: Any]) -> UnsafeMutablePointer<CChar> {
  if JSONSerialization.isValidJSONObject(object),
     let data = try? JSONSerialization.data(withJSONObject: object, options: []),
     let text = String(data: data, encoding: .utf8) {
    return strdup(text)
  }
  return strdup("{\"ok\":false,\"error\":\"Swift module returned non-JSON value\"}")
}

@_cdecl("unikit_swift_manifest")
public func unikit_swift_manifest() -> UnsafeMutablePointer<CChar> {
  encodeJSON(UniKitRegistryHolder.shared.module.manifestPayload())
}

@_cdecl("unikit_swift_invoke")
public func unikit_swift_invoke(
  _ methodPtr: UnsafePointer<CChar>?,
  _ argsPtr: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar> {
  guard let methodPtr else {
    return encodeJSON(["ok": false, "error": "Missing Swift method name"])
  }
  let methodName = String(cString: methodPtr)
  var args: [String: Any] = [:]
  if let argsPtr {
    let raw = String(cString: argsPtr)
    if let data = raw.data(using: .utf8),
       let parsed = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any] {
      args = parsed
    }
  }
  return encodeJSON(UniKitRegistryHolder.shared.module.invoke(methodName, args: args))
}

@_cdecl("unikit_swift_free")
public func unikit_swift_free(_ ptr: UnsafeMutablePointer<CChar>?) {
  if let ptr { free(ptr) }
}
