---
title: Ship and roll back
question: A release is going badly. How do you ship so that you can stop it, and what do you do now?
summary: "No store takes an installed build back. Phased releases, halts, flags and over-the-air updates each undo something different, and you need them before the release."
from:
  ios:
    - delivery-cicd/ci-cd-with-xcode-cloud-and-fastlane: "Explain phased release and how you use it."
    - delivery-cicd/observability-and-release-quality: "What if the crash is on launch and no flag covers it?"
  android:
    - delivery-and-security/release-management-and-staged-rollouts: "How do staged rollouts work on Google Play?"
    - delivery-and-security/release-management-and-staged-rollouts: "Halting versus a hotfix: what does each achieve?"
  flutter:
    - delivery-cicd/ci-cd-pipelines: "What is Shorebird and what are its limits?"
    - delivery-cicd/ci-cd-pipelines: "What do you do when a bad release reaches production?"
  react-native:
    - delivery-security/ota-updates-and-release-strategy: "How do you roll out an update gradually, and how do you roll it back?"
    - delivery-security/observability-and-release-quality: "A flag, an OTA update or a store release: how do you choose the fix for a production problem?"
checked: 2026-12-24
---

I can't take a build back from a phone, so I prepare the ways to stop before I ship. The binary goes out slowly, and each risky feature sits behind a remote flag that is off by default. When a release goes badly, I stop the rollout and turn the feature off first. Then I look for the cause and ship a fix with a higher version.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| Shipping slowly | Phased release: seven fixed steps, for automatic updates only | Staged rollout: a percentage you raise by hand | Both stores, plus a percentage per Shorebird patch | Both stores, plus a percentage per JavaScript update |
| Stopping | Pause. Anyone can still download it from the App Store | Halt. Nobody else can install it or update to it | Same as each store. Patches roll back separately | Same as each store. Updates roll back separately |
| People who already updated | Keep the bad build until they install a newer one | Keep the bad build until they install a newer one | Keep the binary, but can receive a Dart patch | Keep the binary, but can receive a JavaScript update |
| The old version in the store | Can't come back. You submit a new version | Comes back for people who haven't updated | Same as each store | Same as each store |
| Fixing without a new binary | A flag or a server change | A flag or a server change | Also a patch, for Dart code and assets | Also an update, for JavaScript and assets |
| When you get it wrong | A launch crash waits for App Review | You halt, and the first group keeps crashing | A crash in native code, which no patch can reach | An update that needs native code the binary lacks |

## iOS

Phased release takes seven days, from 1 to 100 percent of users with automatic updates. I can pause it for up to 30 days in total. A pause stops automatic updates only. Anyone can still get the new version from the App Store, and I can't return to the previous one.

```swift
@MainActor
final class Flags {
    // A missing key reads as false: the safe default
    private(set) var newCheckout = UserDefaults.standard.bool(forKey: "newCheckout")

    func refresh() async {
        guard let (data, _) = try? await URLSession.shared.data(from: flagsURL),
              let remote = try? JSONDecoder().decode([String: Bool].self, from: data)
        else { return }   // offline or bad data: keep the last known value
        newCheckout = remote["newCheckout"] ?? false
        UserDefaults.standard.set(newCheckout, forKey: "newCheckout")
    }
}
// Read once, when the user opens checkout
func openCheckout() { path.append(flags.newCheckout ? Route.newCheckout : .checkout) }
```

If no flag covers the bug, I submit a fix and request an expedited review, which Apple may refuse. The trap is to remove the app from sale to stop the damage. That ends the phased release, and when the app returns, everyone can get that version at once.

## Android

I choose the percentage and raise it myself. If I halt, no more users get the release. I can even halt a release at 100 percent. Google Play then serves the previous full release to new users and to people who haven't updated. The first release on a track can't be halted this way.

```kotlin
class Flags(private val prefs: SharedPreferences, private val api: FlagsApi) {
    @Volatile var newCheckout = prefs.getBoolean("newCheckout", false)   // safe default
        private set
    suspend fun refresh() {
        try {
            newCheckout = api.flags()["newCheckout"] ?: false
            prefs.edit { putBoolean("newCheckout", newCheckout) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Offline or bad data: keep the last known value
        }
    }
}
// Read once, when the user opens checkout
fun openCheckout() = navigator.goTo(if (flags.newCheckout) NewCheckout else Checkout)
```

The trap is to call this a rollback. Users who already have the bad build stay on it until a higher version code arrives. So I still ship a fix, and I start it at the same percentage, because Play gives it to the same group first.

## Flutter

The binary follows the rules of each store. Flutter has no code push of its own. Shorebird, a third-party service, can replace the Dart code and assets of one specific release. It can't change native code, native resources or the Flutter version.

```dart
class Flags {
  Flags(this._prefs, this._client);
  final SharedPreferencesWithCache _prefs;
  final http.Client _client;
  late bool newCheckout = _prefs.getBool('newCheckout') ?? false;   // the safe default
  Future<void> refresh() async {
    try {
      final remote = jsonDecode(await _client.read(flagsUri)) as Map<String, dynamic>;
      newCheckout = remote['newCheckout'] == true;
      await _prefs.setBool('newCheckout', newCheckout);
    } catch (_) {} // offline or bad data: keep the last known value
  }
}
// Read once, when the user opens checkout
void openCheckout() => router.push(flags.newCheckout ? '/checkout/new' : '/checkout');
```

A patch downloads in the background and runs at the next start of the app. A rollback also waits for the next check and the next start. The trap is to say that code push replaces store releases. The store rules don't allow a patch to change the app's primary purpose. I use it for urgent Dart fixes, and the next store release includes them.

## React Native

The binary follows the store rules, but Expo Update, formerly EAS Update, can replace the JavaScript bundle. I publish to 10 percent first and watch crashes by update ID. Then I raise it with `eas update:edit`, or go back with `eas update:revert-update-rollout`. At 100 percent, `eas update:rollback` returns to an earlier update or to the bundle inside the binary.

```typescript
let newCheckout = storage.getBoolean('newCheckout') ?? false;   // the safe default
export async function refreshFlags() {
  try {
    const response = await fetch(FLAGS_URL);
    if (!response.ok) return;
    const remote: { newCheckout?: boolean } = await response.json();
    newCheckout = remote.newCheckout === true;
    storage.set('newCheckout', newCheckout);
  } catch {} // offline or bad data: keep the last known value
}
// Read once, when the user opens checkout
export const openCheckout = () =>
  router.push(newCheckout ? '/checkout/new' : '/checkout');
```

An update reaches only builds with the same runtime version, which protects old binaries from code they can't run. The trap is to say that a rollback is instant. By default a device checks at launch and applies the result at the next one. A flag works sooner, so I keep both.

## Changing platform

- **From Android to iOS:** pausing is weaker than halting. The App Store still offers the bad version to anyone who opens its page.
- **From iOS to Android:** nothing advances by itself. A staged rollout stays at 5 percent until somebody raises it.
- **From native to Flutter or React Native:** you get a second release channel. It needs its own crash numbers, because one store version can now run several versions of the code.
- **From React Native to Flutter:** if nobody built the release with Shorebird, no patch can reach it.

## What a lead adds

Write the stop rule before the release: which number, compared with the previous version at the same age, makes us stop, and who may do it without a meeting. Then turn a flag off in production once and measure how long most active users take to get the change. Also load flags before the code they protect, because a flag can't stop a crash that happens before the app reads it.
