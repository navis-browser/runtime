// SPDX-License-Identifier: MPL-2.0
// Recorded provider/IPC peers for the extracted production accuracy method.
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <optional>
#include <vector>

#define NS_IMETHODIMP int
#define MOZ_LOG(...) ((void)0)
#define MOZ_KnownLive(value) (value)
constexpr int NS_OK = 0;
template <class T> using RefPtr = T*;
template <class T> struct nsTArray : std::vector<T> {
  void AppendElements(const nsTArray& other) { this->assign(other.begin(), other.end()); }
  size_t Length() const { return this->size(); }
};
struct Geolocation {
  std::vector<uint16_t> errors;
  void NotifyError(uint16_t code) { errors.push_back(code); }
};

static bool contentProcess = false;
bool XRE_IsContentProcess() { return contentProcess; }

struct Provider {
  std::vector<bool> calls;
  void SetHighAccuracy(bool high) { calls.push_back(high); }
};

struct ContentChild {
  bool alive = true;
  std::vector<bool> calls;
  static ContentChild* GetSingleton() {
    static ContentChild child;
    return &child;
  }
  bool IsAlive() { return alive; }
  void SendSetGeolocationHigherAccuracy(bool high) { calls.push_back(high); }
};

struct nsGeolocationService {
  Provider* mProvider = nullptr;
  bool mHigherAccuracy = false;
  bool requested = false;
  std::optional<bool> mStarting;
  nsTArray<RefPtr<Geolocation>> mGeolocators;
  bool HighAccuracyRequested() { return requested; }
  void UpdateAccuracy(bool aForceHigh = false);
  int NotifyError(uint16_t aErrorCode);
};

// PRODUCTION_METHOD

int main() {
  nsGeolocationService service;
  // Request admission and locator shutdown may both update accuracy while
  // native-only selection has no available provider.
  for (bool requested : {false, true}) {
    service.requested = requested;
    service.UpdateAccuracy(false);
    service.UpdateAccuracy(true);
    service.UpdateAccuracy(false);
    assert(!service.mHigherAccuracy);
  }

  Provider provider;
  service.mProvider = &provider;
  service.requested = false;
  service.UpdateAccuracy();
  service.UpdateAccuracy(true);
  service.UpdateAccuracy();
  service.requested = true;
  service.UpdateAccuracy();
  assert((provider.calls == std::vector<bool>{false, true, false, true}));
  assert(service.mHigherAccuracy);

  // Content processes intentionally own no native provider. They must retain
  // IPC forwarding instead of returning at the new parent-only guard.
  contentProcess = true;
  service.mProvider = nullptr;
  service.requested = false;
  auto* child = ContentChild::GetSingleton();
  service.UpdateAccuracy();
  service.UpdateAccuracy(true);
  child->alive = false;
  service.UpdateAccuracy();
  assert((child->calls == std::vector<bool>{false, true}));
  assert(service.mHigherAccuracy);

  // A provider error must permit a subsequent request to start the device.
  // Otherwise the child's in-flight accuracy flag suppresses every retry.
  Geolocation locator;
  service.mGeolocators.push_back(&locator);
  for (bool high : {false, true}) {
    service.mStarting = high;
    assert(service.NotifyError(2) == NS_OK);
    assert(!service.mStarting.has_value());
  }
  assert((locator.errors == std::vector<uint16_t>{2, 2}));
  service.mGeolocators.clear();
  service.mStarting = false;
  assert(service.NotifyError(2) == NS_OK);
  assert(!service.mStarting.has_value());
  std::puts("PASS absent provider, retained provider, content IPC and error retry reset");
}
