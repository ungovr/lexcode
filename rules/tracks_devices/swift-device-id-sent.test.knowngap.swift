// lexcode-expect: 4
// A KNOWN FALSE POSITIVE, not wanted behavior (#13531, swift2 review N5). Each of the four sends
// below is a parameter, a local or a loop variable that only shares the stored property's name,
// unwrapped with the shorthand `guard let deviceID` or `if let deviceID`; none is the vendor
// identifier, yet each is read as the property. The same unwraps written `= deviceID` are not
// read (swift-device-id-sent.neg.test.property.swift). The engine reads the shorthand binding as an
// unwrap of the property itself, and two pattern attempts to exclude a same-named parameter or
// local under it did not take, so the count pins today's engine behavior: an engine or rule fix
// that ends the false positive lowers it, and this file then moves to the negative fixtures.
import UIKit

final class Locks {
    let deviceID = UIDevice.current.identifierForVendor?.uuidString

    func guardParameter(deviceID: String?) -> URLRequest? {
        var request = URLRequest(url: URL(string: "https://locks.example.com/v1/unlock")!)
        guard let deviceID else { return nil }
        request.setValue(deviceID, forHTTPHeaderField: "X-Lock")
        return request
    }

    func ifParameter(deviceID: String?) -> URLRequest {
        var request = URLRequest(url: URL(string: "https://locks.example.com/v1/unlock")!)
        if let deviceID {
            request.setValue(deviceID, forHTTPHeaderField: "X-Lock")
        }
        return request
    }

    func ifLocal(lock: String?) -> URLRequest {
        var request = URLRequest(url: URL(string: "https://locks.example.com/v1/unlock")!)
        let deviceID = lock
        if let deviceID {
            request.setValue(deviceID, forHTTPHeaderField: "X-Lock")
        }
        return request
    }

    func ifLoopVariable(lock: String?) -> URLRequest {
        var request = URLRequest(url: URL(string: "https://locks.example.com/v1/unlock")!)
        for deviceID in [lock] {
            if let deviceID {
                request.setValue(deviceID, forHTTPHeaderField: "X-Lock")
            }
        }
        return request
    }
}
