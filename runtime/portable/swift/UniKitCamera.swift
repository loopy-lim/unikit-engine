import AVFoundation
import Foundation
import ImageIO

private let maxInlinePreviewBytes = 4 * 1024 * 1024

private func authorizationString(_ status: AVAuthorizationStatus) -> String {
  switch status {
  case .authorized: return "granted"
  case .denied: return "denied"
  case .restricted: return "restricted"
  case .notDetermined: return "not-determined"
  @unknown default: return "denied"
  }
}

private func positionString(_ position: AVCaptureDevice.Position) -> String {
  switch position {
  case .front: return "front"
  case .back: return "back"
  case .unspecified: return "external"
  @unknown default: return "external"
  }
}

private func discoverCameras() -> [AVCaptureDevice] {
  var types: [AVCaptureDevice.DeviceType] = [.builtInWideAngleCamera]
  if #available(macOS 14.0, *) {
    types.append(.external)
  } else {
    types.append(.externalUnknown)
  }
  return AVCaptureDevice.DiscoverySession(
    deviceTypes: types,
    mediaType: .video,
    position: .unspecified
  ).devices
}

private final class PhotoCaptureReceiver: NSObject, AVCapturePhotoCaptureDelegate {
  private let semaphore = DispatchSemaphore(value: 0)
  private var photoData: Data?
  private var captureError: Error?

  func photoOutput(
    _ output: AVCapturePhotoOutput,
    didFinishProcessingPhoto photo: AVCapturePhoto,
    error: Error?
  ) {
    if let error {
      captureError = error
    } else {
      photoData = photo.fileDataRepresentation()
    }
    semaphore.signal()
  }

  func wait(timeoutSeconds: Double) throws -> Data {
    if semaphore.wait(timeout: .now() + timeoutSeconds) == .timedOut {
      throw UniKitSwiftError("Camera photo capture timed out")
    }
    if let captureError { throw captureError }
    guard let photoData else {
      throw UniKitSwiftError("Camera produced empty photo data")
    }
    return photoData
  }
}

private func imageDimensions(data: Data) -> (Int, Int) {
  guard let source = CGImageSourceCreateWithData(data as CFData, nil),
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
        let width = props[kCGImagePropertyPixelWidth] as? Int,
        let height = props[kCGImagePropertyPixelHeight] as? Int else {
    return (0, 0)
  }
  return (width, height)
}

private func previewJPEGData(from data: Data) -> Data? {
  if data.count <= maxInlinePreviewBytes { return data }
  guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
  let options: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceThumbnailMaxPixelSize: 1600,
    kCGImageSourceCreateThumbnailWithTransform: true,
  ]
  guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
  let out = NSMutableData()
  guard let dest = CGImageDestinationCreateWithData(out, "public.jpeg" as CFString, 1, nil) else { return nil }
  CGImageDestinationAddImage(dest, thumbnail, [kCGImageDestinationLossyCompressionQuality: 0.78] as CFDictionary)
  guard CGImageDestinationFinalize(dest), out.length <= maxInlinePreviewBytes else { return nil }
  return out as Data
}

public func unikitRegisterSwiftModule() -> UniKitSwiftModule {
  let mod = UniKitSwiftModule(name: "UniKitCamera")

  mod.method("getCameraPermissionStatus") { _ in
    authorizationString(AVCaptureDevice.authorizationStatus(for: .video))
  }

  mod.asyncMethod("requestCameraPermission") { _ in
    let current = AVCaptureDevice.authorizationStatus(for: .video)
    if current != .notDetermined {
      return authorizationString(current)
    }
    let semaphore = DispatchSemaphore(value: 0)
    var granted = false
    AVCaptureDevice.requestAccess(for: .video) { allowed in
      granted = allowed
      semaphore.signal()
    }
    if semaphore.wait(timeout: .now() + 30.0) == .timedOut {
      throw UniKitSwiftError("Camera permission request timed out")
    }
    return granted ? "granted" : "denied"
  }

  mod.method("getAvailableCameraDevices") { _ in
    discoverCameras().map { device in
      [
        "id": device.uniqueID,
        "name": device.localizedName,
        "position": positionString(device.position),
        "hasFlash": device.hasFlash,
        "hasTorch": device.hasTorch,
        "isMultiCam": false,
        "isConnected": device.isConnected,
      ] as [String: Any]
    }
  }

  mod.asyncMethod("capturePhoto") { args in
    let status = AVCaptureDevice.authorizationStatus(for: .video)
    guard status == .authorized else {
      throw UniKitSwiftError("Camera access is \(authorizationString(status))")
    }
    let requestedId = args["deviceId"] as? String
    let requestedPosition = args["position"] as? String
    let devices = discoverCameras()
    let selected = devices.first { device in
      if let requestedId, !requestedId.isEmpty { return device.uniqueID == requestedId }
      if let requestedPosition, !requestedPosition.isEmpty { return positionString(device.position) == requestedPosition }
      return true
    } ?? devices.first
    guard let device = selected else {
      throw UniKitSwiftError("No camera device available")
    }
    let session = AVCaptureSession()
    session.sessionPreset = .photo
    let input = try AVCaptureDeviceInput(device: device)
    guard session.canAddInput(input) else {
      throw UniKitSwiftError("Unable to attach camera input")
    }
    session.addInput(input)
    let output = AVCapturePhotoOutput()
    guard session.canAddOutput(output) else {
      throw UniKitSwiftError("Unable to attach photo output")
    }
    session.addOutput(output)
    session.startRunning()
    defer { session.stopRunning() }
    let receiver = PhotoCaptureReceiver()
    output.capturePhoto(with: AVCapturePhotoSettings(), delegate: receiver)
    let data = try receiver.wait(timeoutSeconds: 10.0)
    let (width, height) = imageDimensions(data: data)
    let filename = "unikit-photo-\(UUID().uuidString).jpg"
    let destination = FileManager.default.temporaryDirectory.appendingPathComponent(filename)
    try data.write(to: destination, options: .atomic)
    var payload: [String: Any] = [
      "path": destination.path,
      "uri": destination.absoluteString,
      "width": width,
      "height": height,
      "deviceId": device.uniqueID,
    ]
    if let preview = previewJPEGData(from: data) {
      payload["dataUri"] = "data:image/jpeg;base64,\(preview.base64EncodedString())"
    }
    return payload
  }

  return mod
}
