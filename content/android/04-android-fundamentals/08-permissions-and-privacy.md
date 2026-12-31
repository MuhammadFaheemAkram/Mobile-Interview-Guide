---
title: Permissions & Privacy
summary: Install-time, runtime and special permissions, the request flow with the Activity Result API, rationale and permanent denial, one-time and auto-reset grants, photo and contact pickers, location and notification permissions, Android 17 privacy changes and privacy by design.
level: core
tags: [android, kotlin, permissions, privacy, runtime-permissions, photo-picker, location, android-17]
checked: 2026-12-23
---

## Overview

Android permissions protect two things: **user data** (contacts, photos, location, microphone) and **system resources** (the network, the alarm clock, other apps' windows). Every app runs in its own Linux user sandbox, so anything outside that sandbox goes through a permission check, enforced either by the kernel (group IDs for the network and some devices) or by a system service that asks the PermissionManager or AppOps before it answers a Binder call.

The model has evolved release by release, and interviewers use that history to test whether you understand *why* each rule exists:

| Release | Change you should be able to explain |
| --- | --- |
| Android 6 (API 23) | Runtime permissions for "dangerous" permissions |
| Android 10 (API 29) | Background location becomes a separate permission, scoped storage starts |
| Android 11 (API 30) | One-time permissions, auto-reset of unused apps, "deny twice means deny forever", background location only from Settings |
| Android 12 (API 31) | Approximate location, Bluetooth permissions without location, privacy dashboard, microphone and camera indicators and toggles |
| Android 13 (API 33) | `POST_NOTIFICATIONS`, granular media permissions, photo picker, `NEARBY_WIFI_DEVICES` |
| Android 14 (API 34) | Selected photos access (`READ_MEDIA_VISUAL_USER_SELECTED`), exact alarms denied by default for most new installs, full-screen intent limits |
| Android 17 (API 37) | `ACCESS_LOCAL_NETWORK` for LAN access, system contact picker, SMS OTP messages delayed three hours |

At senior level the question is rarely "how do I call `requestPermissions`". It is "design the permission experience for a feature", "why does `shouldShowRequestPermissionRationale` return false", "how do you avoid asking for a permission at all", and "how do you keep a 40-module app from leaking permissions through its dependencies". This topic covers all of those. Foreground service types and while-in-use permissions live in Services & Foreground Services, and Keystore and network security live in Android Security (Release, CI/CD & Security).

## How it works under the hood

### Protection levels

Every permission has a protection level declared by whoever defines it (the platform for `android.permission.*`, or an app for its own custom permissions).

| Protection level | Granted when | Examples | Can the user revoke? |
| --- | --- | --- | --- |
| `normal` | At install, silently | `INTERNET`, `ACCESS_NETWORK_STATE`, `VIBRATE`, `WAKE_LOCK` | No |
| `signature` | At install, only if the requesting app is signed with the same key as the defining app (or the platform) | Custom inter-app permissions, `BIND_*` permissions held by the system | No |
| `dangerous` | At runtime, by the user through a system dialog | `CAMERA`, `RECORD_AUDIO`, `ACCESS_FINE_LOCATION`, `READ_CONTACTS`, `POST_NOTIFICATIONS` | Yes, any time |
| Special (app op based) | By the user on a dedicated Settings screen | `SYSTEM_ALERT_WINDOW`, `MANAGE_EXTERNAL_STORAGE`, `SCHEDULE_EXACT_ALARM`, `REQUEST_INSTALL_PACKAGES` | Yes |

`INTERNET` is a normal permission, but it is still enforced: holding it is what lets the app's UID open network sockets, and the kernel makes that check (the `inet` group, and an eBPF filter on recent releases). Remove it and socket creation fails with a permission error.

Signature permissions are how components protect themselves across apps: a bound service declared with `android:permission="com.example.permission.SYNC"` and a `signature` permission can only be bound by your own signed apps. Since Android 5, the installer refuses an app that defines a custom permission already defined by an app with a different signing key, which closed the old "permission squatting" attack.

### Where a check actually happens

```mermaid
sequenceDiagram
  participant App
  participant CS as CameraService
  participant PM as PermissionManager
  participant AO as AppOpsService
  App->>CS: openCamera over Binder
  CS->>PM: checkPermission CAMERA for calling uid
  PM-->>CS: granted
  CS->>AO: noteOp CAMERA for uid and package
  AO-->>CS: allowed, recorded for indicators and dashboard
  CS-->>App: camera device or SecurityException
```

Two layers are involved:

1. **The permission grant** (PermissionManager): is the permission granted to this UID right now? This is what `checkSelfPermission` reads.
2. **The app op** (AppOpsService): is the operation allowed in the current mode, and record that it happened. App ops are what make one-time grants, the privacy dashboard, the microphone and camera indicators, and data access auditing possible. They also gate special permissions: `SYSTEM_ALERT_WINDOW` is an app op, not a classic grant.

The calling UID comes from the Binder transaction, so an app cannot lie about who it is. That is also why a `PendingIntent` you hand to another app executes with *your* identity and permissions, and why its mutability flags matter (Intents, Deep Links & App Links).

### The runtime request flow

```mermaid
flowchart TD
  A["Feature needs a dangerous permission"] --> B{"checkSelfPermission granted?"}
  B -->|"yes"| Z["Use the feature"]
  B -->|"no"| C{"Can the feature work without it, via a picker or intent?"}
  C -->|"yes"| P["Use the picker, no permission"]
  C -->|"no"| D{"shouldShowRequestPermissionRationale?"}
  D -->|"true"| E["Show in-app rationale UI, then launch request"]
  D -->|"false"| F["Launch request directly"]
  E --> G["System dialog"]
  F --> G
  G -->|"granted"| Z
  G -->|"denied"| H{"Rationale now true?"}
  H -->|"yes"| I["Soft denial: degrade gracefully, may ask later"]
  H -->|"no, and an earlier denial was recorded"| J["Permanent denial: explain and link to app settings"]
```

Key mechanics:

- The request is asynchronous and goes through a system activity (`GrantPermissionsActivity` in the PermissionController module). Your activity is paused, then resumed with the result. That is why the result arrives through the Activity Result API and must be registered **before** the activity reaches `STARTED`: after a configuration change or process death, the result is delivered to the new instance through the registry, keyed by the registration order.
- `shouldShowRequestPermissionRationale` returns `true` only when the user has denied once and can still be asked. It returns `false` before the first request, after a grant, after a permanent denial, when the user dismissed the first dialog without answering, and after an "Only this time" grant expires. On its own it cannot tell "can still ask" from "permanently denied". You need to remember that you once saw it return `true`, which proves a real denial, and forget that on a grant. Remembering only "I asked" is not enough: it would send a user whose one-time grant expired to Settings.
- Since Android 11, if the user taps **Deny** for the same permission twice during the app's install lifetime, further requests return denied immediately with no dialog. Dismissing the dialog by tapping outside it does not count as a denial.
- Requests for several permissions at once show one dialog per permission group, in sequence.
- A grant applies to the whole UID: all processes of the app see it immediately. A revocation from Settings **kills the app's processes**, which is why you must handle process death correctly (Configuration Changes & Process Death).

### Permission groups

Dangerous permissions belong to groups (`LOCATION`, `CAMERA`, `CONTACTS`, `NEARBY_DEVICES`, `READ_MEDIA_VISUAL`, and so on). The dialog is worded per group, and if the app already holds one permission in a group, a request for another in the same group may be granted without a dialog.

Do not build logic on group membership. Since Android 10 the platform does not expose the grouping to apps as a stable contract, and Google has moved permissions between groups over the years. Request each permission you need explicitly and check each one explicitly.

### One-time permissions and auto-reset

**One-time permissions** (Android 11+) apply to location, camera and microphone. When the user picks "Only this time", the app holds the permission until shortly after it leaves the foreground: once no activity is visible and no foreground service is running, the system revokes it after a short delay. If the app started a foreground service while visible, the grant lasts as long as that service. The next request shows the dialog again.

**Auto-reset** (Android 11+, and backported to Android 6 to 10 through Google Play services): if an app is not used for a few months, the system revokes its runtime permissions. On Android 12+ this is part of **app hibernation**, which also clears the app's cache and stops it from running jobs, alarms and receiving push messages until the user opens it again. An app that must keep working while unused (a device companion, a backup agent) can ask the user to exempt it:

```kotlin
val status = PackageManagerCompat.getUnusedAppRestrictionsStatus(context).await()
if (status == UnusedAppRestrictionsConstants.API_30 ||
    status == UnusedAppRestrictionsConstants.API_30_BACKPORT ||
    status == UnusedAppRestrictionsConstants.API_31
) {
    val intent = IntentCompat.createManageUnusedAppRestrictionsIntent(context, packageName)
    startActivityForResult(intent, REQUEST_AUTO_RESET) // or an Activity Result launcher
}
```

The consequence for design: **a grant is never permanent**. Check before every use, not once at startup.

### Location: foreground, background, precise, approximate

| Permission | What the user grants | Notes |
| --- | --- | --- |
| `ACCESS_COARSE_LOCATION` | Approximate location, accurate to an area of about 3 square kilometres | Enough for weather, local content, store lists |
| `ACCESS_FINE_LOCATION` | Precise location | Must be requested **together** with coarse on API 31+, the user may downgrade to approximate |
| `ACCESS_BACKGROUND_LOCATION` | Location while no activity is visible and no location FGS runs | Requested separately, after foreground location is granted, and on API 30+ the user grants it on the Settings page, not in a dialog |

"Foreground" for location means: an activity is visible, or a foreground service of type `location` is running (started while the app was in the foreground). A navigation or fitness app almost never needs `ACCESS_BACKGROUND_LOCATION`: a `location` foreground service started from a visible activity covers the "screen off during a run" case. Background location is for geofencing, "find my family" and similar, and Google Play requires a declaration and review for it.

### Media: from storage permission to pickers

| API level | How to read the user's photos |
| --- | --- |
| Up to 32 | `READ_EXTERNAL_STORAGE` (all shared files) |
| 33 | `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO` (granular) |
| 34+ | The same, plus `READ_MEDIA_VISUAL_USER_SELECTED`: the user can grant access to selected items only |
| Any (preferred) | The **photo picker**: no permission at all |

The photo picker runs in a system process and returns content URIs with a temporary read grant to only the items the user picked. On Android 11+ it is provided by the system or by the Google Play system update, and on older devices the `PickVisualMedia` contract falls back to the Google Play services backport or `ACTION_OPEN_DOCUMENT`. Google Play policy restricts `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO` to apps whose core purpose needs broad access (galleries, editors, backup); everyone else is expected to use the picker.

With selected photos access on Android 14+, if your app requests `READ_MEDIA_IMAGES` and declares `READ_MEDIA_VISUAL_USER_SELECTED`, the user may choose "Select photos". Your app then holds `READ_MEDIA_VISUAL_USER_SELECTED` but **not** `READ_MEDIA_IMAGES`, and `MediaStore` queries return only the selected items. If you do not declare the new permission, the system grants a temporary partial access for the session, which surprises apps that assumed "granted means everything".

### Android 17 privacy changes

**Local network access.** Apps targeting API 37 need the runtime permission `ACCESS_LOCAL_NETWORK` to talk to devices on the LAN (casting, printers, smart home, local servers). It sits in the existing `NEARBY_DEVICES` group, so a user who already granted another nearby-devices permission is not prompted again. Android 16 let apps opt in early; on API 37 targets it is enforced. The alternative is to use a system-mediated device picker, which gives access to the chosen device without the permission prompt. Cross-profile loopback traffic is also blocked for all apps.

**Contact picker.** Android 17 adds a system contact picker (`ContactsPickerSessionContract.ACTION_PICK_CONTACTS`) that returns a session URI granting temporary read access to only the contacts and fields the user selected, with multi-select and a selection limit. Apps targeting API 37 that use `Intent.ACTION_PICK` on contacts are upgraded to the new picker automatically. The access is temporary and lost when the process dies, so copy what you need immediately. For "invite a friend" or "share with a contact" features, this replaces `READ_CONTACTS` entirely.

**SMS OTP protection.** SMS messages that carry a one-time code are hidden from other apps for three hours after receipt: `SMS_RECEIVED_ACTION` is withheld and `Telephony.Sms` queries are filtered. WebOTP-format and SMS Retriever-format messages are protected for all apps whatever their target; apps targeting API 37 get the same protection for standard SMS. Exemptions cover roles such as the default SMS app and companion device apps. The fix for an app that auto-fills its own OTP is the **SMS Retriever API** (no permission, the message carries an app hash) or the **SMS User Consent API** (one-tap consent for one message).

**Contacts provider hardening.** For API 37 targets, account name and type columns are removed from `ContactsContract.Data`, and queries from apps without `READ_CONTACTS` run with strict column and grammar checks.

### Other privacy mechanisms worth naming

- **Privacy dashboard and indicators** (Android 12+): users see which apps used location, camera and microphone in the last 24 hours, and a green dot when camera or microphone is in use. Global toggles can cut camera and microphone for every app: your app gets a blank feed or silence, not an exception.
- **Clipboard** (Android 12+ toast on read, Android 13+ auto-clear and `ClipDescription.EXTRA_IS_SENSITIVE` to hide previews of passwords and codes).
- **Data access auditing**: `AppOpsManager.setOnOpNotedCallback` reports every private data access your process makes, with the stack trace, and **attribution tags** (`<attribution>` in the manifest plus `createAttributionContext`) let you label which feature made the access. This is how you find the SDK that reads location you did not expect.
- **Package visibility** (Android 11+): apps see only a filtered list of installed packages unless they declare `<queries>`. Installed-app lists are personal data. `QUERY_ALL_PACKAGES` needs a Play declaration.
- **Restricted settings** (Android 13+): sideloaded apps cannot be granted accessibility or notification listener access without the user explicitly unlocking it, because those were favourite malware paths.

### The Play side: declarations and the Data safety section

Google Play enforces its own rules on top of the platform:

- **Data safety section**: every app declares what data it collects and shares, why, whether it is encrypted in transit and whether users can request deletion. It covers your SDKs too: an analytics or ads SDK that collects device identifiers is your declaration. A mismatch between declared and observed behaviour can get an update rejected or the app removed.
- **Permission declarations** for sensitive permissions: SMS and call log (only for default handlers and a short list of exceptions), background location, `MANAGE_EXTERNAL_STORAGE`, broad photo and video access, `QUERY_ALL_PACKAGES`, exact alarms for non-alarm apps, full-screen intents.
- **Account deletion**: apps that let users create an account must offer deletion in the app and on the web.
- **Target API level**: new apps and updates must target API 36 since 31 August 2026, which pulls in every behaviour change up to Android 16.

## Code examples

### Runtime permission in an Activity with a remembered denial

```kotlin
class CameraActivity : ComponentActivity() {

    // Must be registered before STARTED: a property initialiser or onCreate is fine.
    private val cameraPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            rememberDenial(false)
            openCamera()
        } else {
            onCameraDenied()
        }
    }

    private val prefs by lazy { getSharedPreferences("permissions", MODE_PRIVATE) }

    fun onScanClicked() {
        when {
            ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED -> {
                rememberDenial(false)
                openCamera()
            }

            shouldShowRequestPermissionRationale(Manifest.permission.CAMERA) ->
                // Soft denial earlier: explain first, in our own UI, then ask.
                showRationale(onContinue = { launchCameraRequest() })

            // If the denial is permanent, no dialog shows and the callback gets "denied".
            else -> launchCameraRequest()
        }
    }

    private fun launchCameraRequest() = cameraPermission.launch(Manifest.permission.CAMERA)

    private fun onCameraDenied() {
        when {
            shouldShowRequestPermissionRationale(Manifest.permission.CAMERA) -> {
                rememberDenial(true) // a real denial, but we can ask again
                showFeatureUnavailableMessage()
            }
            // Denied earlier and rationale is false now: permanent. Offer Settings.
            prefs.getBoolean(Manifest.permission.CAMERA, false) -> showGoToSettings()
            // Dialog dismissed without an answer.
            else -> showFeatureUnavailableMessage()
        }
    }

    private fun rememberDenial(denied: Boolean) {
        prefs.edit().putBoolean(Manifest.permission.CAMERA, denied).apply()
    }

    private fun showGoToSettings() {
        val intent = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", packageName, null)
        )
        startActivity(intent)
    }

    private fun openCamera() { /* start CameraX */ }
    private fun showRationale(onContinue: () -> Unit) { /* dialog or bottom sheet */ }
    private fun showFeatureUnavailableMessage() { /* snackbar */ }
}
```

The stored flag means "the user really denied this", not "we asked": it is set only when the rationale method returns `true` and cleared on a grant. That separates a permanent denial from "never asked", "dialog dismissed" and "one-time grant expired", which all return `false`. In a real app store it in DataStore, not SharedPreferences (Jetpack Libraries section), and exclude it from backup, because a restored flag would describe another install.

### A permission state model for Compose

```kotlin
sealed interface PermissionState {
    data object Granted : PermissionState
    data object NotRequested : PermissionState      // or dismissed, or one-time grant expired
    data object Denied : PermissionState            // can ask again, show rationale
    data object PermanentlyDenied : PermissionState // only Settings can fix it
}

fun Activity.permissionState(permission: String, deniedBefore: Boolean): PermissionState =
    when {
        ContextCompat.checkSelfPermission(this, permission) ==
            PackageManager.PERMISSION_GRANTED -> PermissionState.Granted
        shouldShowRequestPermissionRationale(permission) -> PermissionState.Denied
        deniedBefore -> PermissionState.PermanentlyDenied
        else -> PermissionState.NotRequested
    }

@Composable
fun rememberPermissionState(
    permission: String,
    denials: DenialStore, // in-memory copy of a DataStore, survives process death
): Pair<PermissionState, () -> Unit> {
    val activity = LocalActivity.current ?: error("Needs an Activity")
    var state by remember(permission) {
        mutableStateOf(activity.permissionState(permission, denials.wasDenied(permission)))
    }

    fun refresh() {
        state = activity.permissionState(permission, denials.wasDenied(permission))
        when (state) {
            PermissionState.Granted -> denials.setDenied(permission, false)
            PermissionState.Denied -> denials.setDenied(permission, true)
            else -> Unit
        }
    }

    val launcher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { refresh() }

    // Re-check when we come back from Settings: the user may have granted or revoked.
    LifecycleResumeEffect(permission) {
        refresh()
        onPauseOrDispose { }
    }

    return state to { launcher.launch(permission) }
}

interface DenialStore {
    fun wasDenied(permission: String): Boolean
    fun setDenied(permission: String, denied: Boolean)
}
```

Re-checking in `ON_RESUME` matters: the user can change a permission in Settings while your app is in the background, and a revocation kills your process, but a grant does not, so an app returning from Settings must refresh its state.

### Photo picker with no permission

```kotlin
class ProfilePhotoFragment : Fragment() {

    private val pickPhoto = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri != null) viewModel.onPhotoPicked(uri)
    }

    private val pickGallery = registerForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(maxItems = 10)
    ) { uris: List<Uri> ->
        if (uris.isNotEmpty()) viewModel.onAttachments(uris)
    }

    private val viewModel: ProfileViewModel by viewModels()

    fun onChangePhotoClicked() {
        pickPhoto.launch(
            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
        )
    }

    fun onAttachClicked() {
        pickGallery.launch(
            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)
        )
    }
}

// The grant is temporary. To keep using the URI after the process dies
// (for a draft that survives restarts), persist it, or better, copy the bytes.
fun Context.persistPickedUri(uri: Uri) {
    contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
}
```

Copying the image into app storage (downsampled) is usually the better choice: a persisted grant breaks if the user deletes the photo, and the app keeps a dependency on another app's file.

### Media permissions across API levels, including selected photos

```xml
<!-- AndroidManifest.xml -->
<uses-permission
    android:name="android.permission.READ_EXTERNAL_STORAGE"
    android:maxSdkVersion="32" />
<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
<uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />
<uses-permission android:name="android.permission.READ_MEDIA_VISUAL_USER_SELECTED" />
```

```kotlin
enum class MediaAccess { Full, Partial, None }

fun Context.mediaAccess(): MediaAccess {
    fun granted(p: String) =
        ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    return when {
        Build.VERSION.SDK_INT >= 33 &&
            (granted(Manifest.permission.READ_MEDIA_IMAGES) ||
                granted(Manifest.permission.READ_MEDIA_VIDEO)) -> MediaAccess.Full

        Build.VERSION.SDK_INT >= 34 &&
            granted(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) -> MediaAccess.Partial

        Build.VERSION.SDK_INT <= 32 &&
            granted(Manifest.permission.READ_EXTERNAL_STORAGE) -> MediaAccess.Full

        else -> MediaAccess.None
    }
}

fun mediaPermissionsToRequest(): Array<String> = when {
    Build.VERSION.SDK_INT >= 34 -> arrayOf(
        Manifest.permission.READ_MEDIA_IMAGES,
        Manifest.permission.READ_MEDIA_VIDEO,
        Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
    )
    Build.VERSION.SDK_INT == 33 -> arrayOf(
        Manifest.permission.READ_MEDIA_IMAGES,
        Manifest.permission.READ_MEDIA_VIDEO,
    )
    else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
}
```

In `Partial` mode a gallery app should show the selected items plus a "manage selection" entry that requests the permissions again, which lets the user add more items. Re-query `MediaStore` when the app resumes, because the selection can change.

### Location: foreground first, background later, in two steps

```kotlin
class TrackingSetupActivity : ComponentActivity() {

    private val foregroundLocation = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { result ->
        val fine = result[Manifest.permission.ACCESS_FINE_LOCATION] == true
        val coarse = result[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        when {
            fine -> onPreciseLocation()
            coarse -> onApproximateOnly() // user downgraded: adapt, do not nag
            else -> onLocationDenied()
        }
    }

    private val backgroundLocation = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted -> if (granted) enableGeofences() }

    fun startSetup() {
        // API 31+: fine must be requested together with coarse.
        foregroundLocation.launch(
            arrayOf(
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
            )
        )
    }

    // Called only later, from a screen that explains geofencing, and only if
    // foreground location is already granted. On API 30+ this opens Settings
    // where the user must pick "Allow all the time".
    fun requestBackgroundForGeofencing() {
        if (Build.VERSION.SDK_INT >= 29) {
            backgroundLocation.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        }
    }

    private fun onPreciseLocation() {}
    private fun onApproximateOnly() {}
    private fun onLocationDenied() {}
    private fun enableGeofences() {}
}
```

For apps targeting API 30+, requesting background and foreground location in the same call is ignored: the system grants neither through that request. Always two steps.

### Android 17: local network access and SMS Retriever

```xml
<uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />
```

```kotlin
private const val ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

class CastDiscovery(private val activity: ComponentActivity) {

    private val request = activity.registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted -> if (granted) startMdnsDiscovery() else showManualIpEntry() }

    fun discover() {
        val needsPermission = Build.VERSION.SDK_INT >= 37 &&
            activity.applicationInfo.targetSdkVersion >= 37
        if (!needsPermission ||
            ContextCompat.checkSelfPermission(activity, ACCESS_LOCAL_NETWORK) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            startMdnsDiscovery()
        } else {
            request.launch(ACCESS_LOCAL_NETWORK)
        }
    }

    private fun startMdnsDiscovery() { /* NsdManager.discoverServices(...) */ }
    private fun showManualIpEntry() {}
}
```

```kotlin
// OTP without any SMS permission. The server must append the app hash to the SMS.
class OtpReader(private val context: Context) {

    fun start(onCode: (String) -> Unit): BroadcastReceiver {
        SmsRetriever.getClient(context).startSmsRetriever() // listens for up to 5 minutes

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                if (intent.action != SmsRetriever.SMS_RETRIEVED_ACTION) return
                val extras = intent.extras ?: return
                val status = BundleCompat.getParcelable(
                    extras, SmsRetriever.EXTRA_STATUS, Status::class.java
                ) ?: return
                if (status.statusCode == CommonStatusCodes.SUCCESS) {
                    val message = extras.getString(SmsRetriever.EXTRA_SMS_MESSAGE).orEmpty()
                    Regex("""\b(\d{6})\b""").find(message)?.groupValues?.get(1)?.let(onCode)
                }
            }
        }
        ContextCompat.registerReceiver(
            context,
            receiver,
            IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION),
            SmsRetriever.SEND_PERMISSION, // only Play services may send it
            null,
            ContextCompat.RECEIVER_EXPORTED,
        )
        return receiver
    }
}
```

The receiver is exported because Google Play services delivers the broadcast, and the `SEND_PERMISSION` argument restricts senders to holders of that permission, so a malicious app cannot inject a fake code.

### Auditing data access with attribution tags

```xml
<manifest>
    <attribution android:tag="nearbyStores" android:label="@string/attr_nearby_stores" />
    <attribution android:tag="adsSdk" android:label="@string/attr_ads" />
</manifest>
```

```kotlin
class PrivacyAuditor(private val app: Application) {

    fun install() {
        if (Build.VERSION.SDK_INT < 30) return
        val appOps = app.getSystemService(AppOpsManager::class.java)
        appOps.setOnOpNotedCallback(app.mainExecutor, object : AppOpsManager.OnOpNotedCallback() {
            override fun onNoted(op: SyncNotedAppOp) {
                log("sync", op.op, op.attributionTag, Throwable().stackTraceToString())
            }
            override fun onSelfNoted(op: SyncNotedAppOp) {
                log("self", op.op, op.attributionTag, Throwable().stackTraceToString())
            }
            override fun onAsyncNoted(op: AsyncNotedAppOp) {
                // Async: no useful stack. The message comes from the system service.
                log("async", op.op, op.attributionTag, op.message)
            }
        })
    }

    private fun log(kind: String, op: String, tag: String?, detail: String) {
        // Debug builds: log. Release: sample and send to your privacy dashboard.
        Log.d("PrivacyAudit", "$kind $op tag=$tag\n$detail")
    }
}

// Each feature uses its own attributed context.
val storesContext = context.createAttributionContext("nearbyStores")
val locationManager = storesContext.getSystemService(LocationManager::class.java)
```

Only one callback can be set per process, so install it once from `Application.onCreate` in debug and internal builds.

### Removing a permission a library adds

```xml
<manifest xmlns:tools="http://schemas.android.com/tools">
    <!-- An SDK's manifest declares this; our app does not need it. -->
    <uses-permission
        android:name="android.permission.READ_PHONE_STATE"
        tools:node="remove" />
    <uses-permission
        android:name="com.google.android.gms.permission.AD_ID"
        tools:node="remove" />
</manifest>
```

Check the merged manifest (Android Studio's Merged Manifest tab, or `build/intermediates/merged_manifests/`) in CI and fail the build when a new permission appears. Problem 2 below shows that check.

## Pitfalls and interview traps

> [!TRAP]
> **"`shouldShowRequestPermissionRationale` false means permanently denied."** It is also false before the first request and after a grant. It is false again after a dismissed first dialog or an expired one-time grant, so an "asked before" flag is not enough either. Store a flag when you see it return true and clear it on a grant; permanent denial is "flag set, not granted, rationale false".

> [!TRAP]
> **"Ask for all permissions on first launch."** Users deny out of context, and after two denials the dialog never shows again. Ask at the moment of use, from a user action, with the feature's value visible. Onboarding prompts are acceptable only for permissions the app cannot function without, and even then a pre-prompt screen should explain.

> [!TRAP]
> **"Once granted, always granted."** Users revoke in Settings, one-time grants expire when the app goes to the background, and auto-reset revokes grants of unused apps. Check with `checkSelfPermission` immediately before each protected call, not once in `Application.onCreate`.

> [!WARNING]
> Revoking a permission from Settings kills the app process. If your screen state is not restorable (no `SavedStateHandle`, no persisted draft), the user returns to an app that lost their work. Test with "revoke from Settings, return via Recents".

> [!TRAP]
> **"Request fine and background location together."** For apps targeting API 30+ the system ignores that request and grants neither, and for apps targeting API 31+ a request for fine without coarse is also invalid and may be ignored. Request fine plus coarse first, then background separately from a screen that explains why.

> [!TRAP]
> **"I need `READ_MEDIA_IMAGES` to let users pick a profile picture."** The photo picker needs no permission, works back to old API levels through the backport, and is what Play policy expects. Broad media access is for galleries, editors and backup apps.

> [!WARNING]
> Assuming granted media permission means full library access breaks on Android 14+: with "Select photos", `MediaStore` returns only the selected items and the app holds `READ_MEDIA_VISUAL_USER_SELECTED` instead of `READ_MEDIA_IMAGES`. A gallery that shows an empty grid with no way to add photos is a real bug class.

> [!TRAP]
> **"Permission groups let me request one and get the others."** Group auto-grant is an implementation detail and groups have changed between releases. Always request and check each permission you need.

> [!WARNING]
> A library can add `READ_PHONE_STATE`, `ACCESS_FINE_LOCATION` or `AD_ID` to your merged manifest. That changes your Data safety obligations and can trigger a Play policy rejection. Review merged manifest diffs on every dependency upgrade.

> [!TRAP]
> **"Reading SMS is the way to auto-fill OTP."** It needs a restricted permission that Play grants only to default SMS handlers, and on Android 17 OTP messages are hidden from other apps for three hours anyway. Use SMS Retriever or SMS User Consent.

> [!TRAP]
> **"The contact picker result is mine forever."** The Android 17 picker returns a session URI with temporary access, lost when the process dies. Read the selected fields and store what the feature needs right away.

## Interview questions

### Q1. What are the permission protection levels on Android, and how is each granted?

There are three classic levels plus special permissions. **Normal** permissions (`INTERNET`, `VIBRATE`, `ACCESS_NETWORK_STATE`) are low risk and granted silently at install. **Signature** permissions are granted at install only if the requesting app is signed with the same certificate as the app that defines the permission; they protect cooperation between your own apps and system-only capabilities. **Dangerous** permissions protect private data or sensitive hardware (`CAMERA`, `RECORD_AUDIO`, location, contacts, `POST_NOTIFICATIONS`) and are granted at runtime by the user, who can revoke them at any time.

**Special** permissions (`SYSTEM_ALERT_WINDOW`, `MANAGE_EXTERNAL_STORAGE`, `SCHEDULE_EXACT_ALARM`, `REQUEST_INSTALL_PACKAGES`, `PACKAGE_USAGE_STATS`) are app ops that the user toggles on a dedicated Settings screen you open with an intent such as `Settings.ACTION_MANAGE_OVERLAY_PERMISSION`. You check them with dedicated APIs (`Settings.canDrawOverlays`, `AlarmManager.canScheduleExactAlarms`, `Environment.isExternalStorageManager`), not with `checkSelfPermission`.

Enforcement happens on the system side: a system service checks the calling UID from the Binder transaction, so the app cannot bypass it.

### Q2. Walk me through the runtime permission flow you implement.

Check first with `ContextCompat.checkSelfPermission`. If granted, proceed. If not, ask whether the feature can avoid the permission entirely (a picker or a system intent). If it cannot, check `shouldShowRequestPermissionRationale`: if true, the user denied once, so show an in-app explanation first. Then launch the request through an Activity Result launcher registered before `STARTED`.

In the result callback: granted means proceed. Denied with rationale now true is a soft denial: degrade the feature and allow a later retry. Denied with rationale false after an earlier real denial is a permanent denial: the system dialog will not appear again, so show a screen that explains and deep links to the app's details page in Settings.

Two production details: record in persistent storage that rationale was once true (and clear it on a grant), because rationale alone cannot distinguish "never asked", "dismissed" or "one-time grant expired" from "permanently denied", and re-check state on resume, because users change permissions in Settings while the app is in the background.

### Q3. Why must the Activity Result launcher be registered before the activity is started?

Because the result may be delivered to a different instance. The permission dialog is a separate activity; while it is showing, your activity can be destroyed by a configuration change or the process can be killed. When the user answers, the result is routed through the `ActivityResultRegistry`, which restores pending requests from saved state and matches them to launchers by the key generated at registration time. If registration happened in a click handler, the new instance would have no launcher registered for that key, so your callback would not run.

That is why `registerForActivityResult` throws if called after `onStart`, and why in Compose `rememberLauncherForActivityResult` must be called unconditionally in composition, not inside an `if` that may not run after recreation.

### Q4. What does `shouldShowRequestPermissionRationale` return in each state?

| State | `checkSelfPermission` | Rationale |
| --- | --- | --- |
| Never asked, first dialog dismissed, or one-time grant expired | Denied | `false` |
| Denied once, can ask again | Denied | `true` |
| Denied twice (Android 11+) or "Don't ask again" (older) | Denied | `false` |
| Granted | Granted | `false` |
| Restricted by device policy | Denied | `false` |

So `false` plus denied is ambiguous between "can still ask" and "permanently denied". The fix is to persist a flag when you see `true` (proof of a real denial) and clear it when the permission is granted. A flag set at launch time is a common bug: it reports an expired "Only this time" grant as permanent. Some teams instead launch the request and measure time: if the callback returns denied within a few hundred milliseconds and no dialog appeared, treat it as permanent. That heuristic is fragile; the stored flag is the reliable approach.

### Q5. What changed with permissions in Android 11?

Four things. **One-time permissions** for location, camera and microphone ("Only this time"), revoked shortly after the app leaves the foreground. **Auto-reset**: runtime permissions of apps unused for a few months are revoked, and Google Play services backported it to Android 6 to 10. **Deny twice means deny forever**: after the user denies the same permission twice, requests return denied with no dialog. **Background location** can no longer be granted from the dialog: the request sends the user to Settings where they must choose "Allow all the time", and the request must be separate from the foreground one.

The design consequence is that grants are short-lived and requests are scarce, so you must ask in context and handle revocation everywhere.

### Q6. How does location permission work today: precise, approximate, foreground and background?

Foreground location is `ACCESS_COARSE_LOCATION` and `ACCESS_FINE_LOCATION`. On API 31+ the dialog offers precise or approximate, so you must request both together; the user may grant only coarse, and your app must work with that (show nearby stores by area, skip turn-by-turn). "Foreground" means an activity is visible or a foreground service of type `location` is running.

`ACCESS_BACKGROUND_LOCATION` is a separate permission, requested only after foreground is granted, and on API 30+ granted by the user in Settings. Google Play requires a declaration and a video of the feature for it.

> [!SENIOR]
> The senior move is to avoid background location. A run tracker or a driver app uses a `location` foreground service started while the app is visible, which keeps location access with the screen off and shows the user a notification. Background location is for geofencing and family safety use cases. In a review I would ask "what breaks if we only have while-in-use access?" before approving the permission, because each sensitive permission costs install conversion, Play review time and Data safety disclosures.

### Q7. How do you let a user choose a photo without any storage permission?

Use the photo picker through `ActivityResultContracts.PickVisualMedia` or `PickMultipleVisualMedia`. The picker is a system UI running outside your process; it returns content URIs with a temporary read grant for only the selected items. No manifest permission, no dialog, nothing to declare in a permission declaration form.

It is available on Android 11+ through the system or the Google Play system update, and the AndroidX contract falls back to a Play services backport or `ACTION_OPEN_DOCUMENT` on older devices, so one code path works everywhere. The grant ends with the process: persist it with `takePersistableUriPermission` if you need the URI later, or better, copy and downsample the bytes into app storage immediately.

### Q8. What is selected photos access and how does it break naive code?

On Android 14+, when an app requests `READ_MEDIA_IMAGES` or `READ_MEDIA_VIDEO`, the dialog offers "Select photos". If the app declares `READ_MEDIA_VISUAL_USER_SELECTED`, the user's choice results in that permission being granted and the broad ones staying denied, and `MediaStore` returns only the selected items. If the app does not declare it, the system gives a temporary, session-only partial grant.

Naive code checks only `READ_MEDIA_IMAGES`, sees "denied", and shows an error even though the user did grant something, or it sees "granted" in compatibility mode and assumes the whole library is visible. Correct code models three states (full, partial, none), shows a "manage selection" affordance in the partial state that re-launches the request, and re-queries `MediaStore` on resume.

### Q9. How does `POST_NOTIFICATIONS` work and when should you ask for it?

Since Android 13, posting notifications needs the runtime permission `POST_NOTIFICATIONS`. If the app targets 33+, it decides when to ask. If it targets 32 or lower, the system shows the prompt itself when the app creates its first notification channel, at a moment you do not control. Apps already installed when the device upgrades may get it pre-granted if the user had notifications enabled.

Ask in context, after the user does something that makes the value obvious ("Notify me when my order ships"), and never on the first screen for an app whose notifications are optional. Exemptions: media session notifications, and foreground service notifications still appear in the Task Manager even when the permission is denied, though not in the shade. The Notifications & Push Messaging topic covers channels and FCM.

### Q10. How do you read OTP codes from SMS, and what changed in Android 17?

Not with `READ_SMS`: SMS and call log permissions are hard-restricted, and Google Play allows them only for default handlers and a short list of exceptions. Use the **SMS Retriever API**: start a retriever, the server sends an SMS containing a short hash derived from your app's package name and signing certificate, and Play services delivers that one message to your app through a broadcast, with no permission. If you cannot change the SMS format, use the **SMS User Consent API**, which asks the user to share a single message.

Android 17 makes this mandatory in practice: OTP-bearing SMS messages are hidden from other apps for three hours after receipt (`SMS_RECEIVED_ACTION` withheld, `Telephony.Sms` queries filtered). WebOTP and Retriever-format messages are protected for all apps, and apps targeting API 37 get the protection for standard SMS. Any app still scraping SMS for codes simply stops getting them in time.

### Q11. What is `ACCESS_LOCAL_NETWORK` and how do you migrate a casting or smart home app?

On Android 17, apps targeting API 37 need the runtime permission `ACCESS_LOCAL_NETWORK` to reach devices on the local network: mDNS discovery, SSDP, direct TCP or UDP to private addresses. It belongs to the `NEARBY_DEVICES` group, so users who already granted Bluetooth scan or connect are not prompted again. Android 16 allowed opting in early.

Migration plan: declare the permission, request it at the moment the user opens device discovery with a short explanation, and keep a manual fallback (enter an IP address, or cloud relay). Where the platform offers a system-mediated device picker for your protocol, prefer it, because the user chooses one device and no broad permission is needed. Test against both a fresh install and an upgrade from a build targeting API 36, where the prompt appears for the first time on the next discovery.

> [!SENIOR]
> I would gate the target API bump on this: the target 37 PR includes the permission request flow, a feature flag for the fallback, and an analytics event for grant rate. Local network access was previously invisible to users, so expect a noticeable share of denials and design the empty state accordingly.

### Q12. What is the Android 17 contact picker and why use it?

A system picker launched with `ContactsPickerSessionContract.ACTION_PICK_CONTACTS`. The app lists the data fields it wants (phone, email, postal address MIME types), can enable multi-select with a limit, and receives a session URI. Querying that URI with `ContentResolver` returns only the selected contacts and fields, following the `ContactsContract.Data` schema. Apps targeting API 37 that use `ACTION_PICK` are upgraded to the new picker automatically.

The benefit is that features such as "invite a friend" or "send to a contact" no longer need `READ_CONTACTS`, which exposes the whole address book. The constraint is that access is temporary and lost when the process dies, so read and store what you need immediately.

### Q13. A library you added requests a permission you do not want. What do you do?

First confirm where it comes from: the merged manifest view in Android Studio shows which manifest contributed each element. Then decide whether the library actually needs it for the features you use. If not, remove it with `tools:node="remove"` on a `<uses-permission>` element in your app manifest. Test the code paths that call the library, because some SDKs check the permission and degrade, while others crash with a `SecurityException`.

Then prevent recurrence: a CI step that extracts `<uses-permission>` from the release merged manifest and compares it with a checked-in allowlist fails the build on any change. Permissions affect Play declarations and the Data safety form, so a dependency bump must not change them silently.

### Q14. What is the Data safety section, and how does engineering own it?

It is a Play Store listing section in which the developer declares which user data the app collects and shares, for what purpose, whether it is optional, whether it is encrypted in transit and whether users can request deletion. It covers third-party SDKs bundled in the app: their collection is your collection.

Engineering owns it because only engineering knows what the binary does. In practice: maintain an inventory of SDKs and the data each collects (vendors publish guidance), tie it to the dependency review process, use data access auditing and attribution tags in internal builds to detect unexpected access, and review the form whenever a permission, SDK or analytics event schema changes. A mismatch between the form and observed behaviour is a policy violation.

### Q15. How would you find out which part of a large app is accessing location unexpectedly?

Use data access auditing. Register an `AppOpsManager.OnOpNotedCallback` in internal builds; it is called for every private data access with the op name, the attribution tag and, for synchronous accesses, a stack trace from your own call site. Define an `<attribution>` tag per feature and give each feature module an attributed context (`createAttributionContext`), so the callback tells you which feature made the call.

Async notes (a location callback delivered later) have no useful stack, but carry the attribution tag and a message from the system service. Feed the results into logs or a dashboard. In a 40-module app, this typically finds an SDK initialised with the application context and polling location, which shows up untagged.

### Q16. How do you request special permissions such as exact alarms or overlay?

They have no runtime dialog. You check with a dedicated API, explain in your own UI, then send the user to a Settings screen with an intent, and re-check when the app resumes.

```kotlin
fun Context.ensureExactAlarms(launch: (Intent) -> Unit) {
    if (Build.VERSION.SDK_INT < 31) return
    val alarms = getSystemService(AlarmManager::class.java)
    if (!alarms.canScheduleExactAlarms()) {
        launch(
            Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
                .setData(Uri.fromParts("package", packageName, null))
        )
    }
}
```

For exact alarms specifically: on Android 14+ `SCHEDULE_EXACT_ALARM` is denied by default for most newly installed apps targeting 33+. Alarm clocks and calendars can declare `USE_EXACT_ALARM`, which is granted at install but restricted by Play policy to those categories. Everyone else should use inexact alarms or WorkManager. Listen for `ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED` to reschedule after a grant, and note that revocation kills the app and cancels its exact alarms.

### Q17. What does "privacy by design" mean concretely in an Android app?

Five practices I would expect in a code review:

1. **Data minimisation**: use pickers instead of broad permissions, approximate instead of precise location where it is enough, and collect only the fields a feature needs.
2. **Ask in context, degrade gracefully**: every permission has a denied path that keeps the app usable.
3. **Short retention and local processing**: process sensitive data on device where possible, set retention on logs and analytics, never log personal data or tokens.
4. **Protect at rest and in transit**: Keystore-backed keys, encrypted storage for secrets, TLS with Certificate Transparency (on by default for API 37 targets), `FLAG_SECURE` on screens with sensitive content (which also blocks content capture on Android 17, since `setContentCaptureEnabled(false)` no longer works for API 37 targets).
5. **Visibility and control**: a privacy settings screen, account and data deletion, an SDK inventory that matches the Data safety form.

> [!SENIOR]
> At lead level, privacy is a process, not a screen. I would put a permission allowlist check in CI, add a privacy review item to the PR template for new SDKs and analytics events, and assign an owner for the Data safety form per release. The cost of getting it wrong is a rejected release during a launch week, which is far more expensive than the review.

### Q18. Your app's camera feature shows a black preview for some users. Permission is granted. What could it be?

The likely cause is the **camera privacy toggle** (Android 12+): when the user disables camera access globally, apps keep their permission but receive a blank feed, with no exception. The same applies to the microphone toggle (silence). Other candidates: another app holds the camera (handle `CameraDevice.StateCallback.onError` and disconnect), a device policy disables the camera, or your own code never attached the preview surface or bound the use case to a started lifecycle.

To handle the toggle, `SensorPrivacyManager.supportsSensorToggle` (API 31+) reports whether the device has the toggle, but there is no public API to read whether it is on. The system shows its own dialog asking to unblock when you open the camera. Your UI can add a hint ("Check that camera access is on in quick settings") when the toggle is supported; detecting a stream of black frames is a last resort.

## Problem solving

### Problem 1: A reusable permission gate for a feature module

Design a small API that a feature screen in Compose can use to gate an action behind a dangerous permission. It must: distinguish not requested, denied, permanently denied and granted; survive configuration changes and process death; refresh when the user returns from Settings; and be testable without a device.

#### Solution

Split the decision logic (pure, testable) from the Android glue (launcher, rationale query, Settings intent).

```kotlin
// Pure logic: no Android types, unit-testable.
data class PermissionInputs(
    val granted: Boolean,
    val deniedBefore: Boolean, // rationale was true at some point since the last grant
    val rationale: Boolean,
)

sealed interface GateState {
    data object Granted : GateState
    data object ShouldRequest : GateState
    data object ShouldExplain : GateState
    data object ShouldOpenSettings : GateState
}

fun decide(input: PermissionInputs): GateState = when {
    input.granted -> GateState.Granted
    input.rationale -> GateState.ShouldExplain
    input.deniedBefore -> GateState.ShouldOpenSettings
    else -> GateState.ShouldRequest // never asked, dismissed, or one-time grant expired
}

// Android glue.
class PermissionGate(
    private val activity: ComponentActivity,
    private val permission: String,
    private val denials: DenialStore, // as in the Compose example
    private val onResult: (GateState) -> Unit,
) {
    private val launcher = activity.registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { onResult(current()) }

    fun current(): GateState {
        val granted = ContextCompat.checkSelfPermission(activity, permission) ==
            PackageManager.PERMISSION_GRANTED
        val rationale = activity.shouldShowRequestPermissionRationale(permission)
        if (granted) denials.setDenied(permission, false)
        else if (rationale) denials.setDenied(permission, true)
        return decide(PermissionInputs(granted, denials.wasDenied(permission), rationale))
    }

    fun request() = launcher.launch(permission)

    fun openSettings() {
        activity.startActivity(
            Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", activity.packageName, null)
            )
        )
    }
}
```

```kotlin
class DecideTest {
    @Test fun permanentDenial() {
        assertEquals(
            GateState.ShouldOpenSettings,
            decide(PermissionInputs(granted = false, deniedBefore = true, rationale = false))
        )
    }

    @Test fun firstTime() {
        assertEquals(
            GateState.ShouldRequest,
            decide(PermissionInputs(granted = false, deniedBefore = false, rationale = false))
        )
    }
}
```

Why it holds up: the gate registers in the activity's construction path, so results survive recreation; the denial flag lives in persistent storage, so the state is correct after process death; `current()` is cheap and called again from `ON_RESUME`; and the decision table is a pure function with four outcomes to test (two shown). The trade-off is one more persisted flag per permission, which is negligible. If the user clears app data, the flag resets, but so do the grants, so the state stays consistent.

### Problem 2: Fail the build when the merged manifest gains a permission

A dependency upgrade silently added `ACCESS_FINE_LOCATION` last quarter and nobody noticed until Play review. Add a guard.

#### Solution

Extract permissions from the merged release manifest after `processReleaseMainManifest` and compare with a checked-in allowlist.

```kotlin
// build-logic: a task registered by a convention plugin for the app module.
abstract class CheckPermissionsTask : DefaultTask() {

    @get:InputFile
    abstract val mergedManifest: RegularFileProperty

    @get:InputFile
    abstract val allowlist: RegularFileProperty

    @get:OutputFile
    abstract val report: RegularFileProperty

    @TaskAction
    fun check() {
        val doc = DocumentBuilderFactory.newInstance()
            .apply { isNamespaceAware = true }
            .newDocumentBuilder()
            .parse(mergedManifest.get().asFile)

        val androidNs = "http://schemas.android.com/apk/res/android"
        val nodes = doc.getElementsByTagName("uses-permission")
        val actual = (0 until nodes.length)
            .map { (nodes.item(it) as Element).getAttributeNS(androidNs, "name") }
            .toSortedSet()

        val allowed = allowlist.get().asFile.readLines()
            .map { it.trim() }
            .filter { it.isNotEmpty() && !it.startsWith("//") }
            .toSortedSet()

        val added = actual - allowed
        val removed = allowed - actual
        report.get().asFile.writeText(
            "added=$added\nremoved=$removed\n"
        )
        if (added.isNotEmpty()) {
            throw GradleException(
                "New permissions in merged manifest: $added. " +
                    "Remove with tools:node=\"remove\" or update permissions-allowlist.txt " +
                    "after a privacy review."
            )
        }
    }
}
```

Wire `mergedManifest` from the variant's artifact (`variant.artifacts.get(SingleArtifact.MERGED_MANIFEST)` through `androidComponents.onVariants`) so the task stays correct under AGP 9's new variant API, and make `check` depend on it in CI. Also check `uses-permission-sdk-23` elements if your dependencies use them. Removed permissions are reported but do not fail, so cleanup is easy. Complexity is trivial; the value is that a permission change now needs an explicit, reviewed edit to a file with an owner.

### Problem 3: Choose the least-privileged design for three features

For each feature, pick the mechanism and the permissions: (a) attach a document to a support ticket, (b) show weather for the user's area on the home screen, (c) a fitness app that records a run with the screen off.

#### Solution

| Feature | Mechanism | Permissions | Why |
| --- | --- | --- | --- |
| Attach a document | `ActivityResultContracts.OpenDocument` (Storage Access Framework) | None | The system picker grants a URI for the chosen file only |
| Weather for the area | Fused location, last known or single current fix, priority balanced | `ACCESS_COARSE_LOCATION` only, requested when the user opens the weather card or taps "Use my location" | Area accuracy is enough; a manual city entry is the denied path |
| Run with screen off | `location` foreground service started from the visible "Start run" screen | `ACCESS_FINE_LOCATION` plus coarse, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `POST_NOTIFICATIONS` for the ongoing notification | While-in-use access extends to the FGS; no background location, so no Play declaration and a higher grant rate |

The reasoning to say out loud: start from what the user is doing, pick the narrowest system-mediated mechanism, and only add a permission when no picker or intent can do it. For (c) mention that if the user grants only approximate location, the run cannot be tracked accurately, so the app should explain that precise location is needed for distance and offer to open Settings, rather than recording a useless track.

## Recap

- Protection levels: normal (install, silent), signature (same signing key), dangerous (runtime, revocable), special (app ops, Settings screen, dedicated check APIs).
- Enforcement is on the system side against the Binder calling UID; app ops record usage for indicators, the dashboard and auditing.
- Register Activity Result launchers before `STARTED`; check before every use; re-check on resume because grants change behind your back.
- `shouldShowRequestPermissionRationale` is false before the first ask, after a dismissed dialog or expired one-time grant, and after permanent denial; persist that it was once true, and clear that on a grant, to tell them apart. Two denials on Android 11+ mean no more dialogs.
- One-time grants and auto-reset make grants temporary; revocation from Settings kills the process.
- Location: request fine with coarse, accept approximate, request background separately (Settings on API 30+), prefer a `location` FGS over background location.
- Prefer pickers: photo picker (no permission), Storage Access Framework, Android 17 contact picker (temporary session URI). Handle selected photos access as a third state.
- Android 17: `ACCESS_LOCAL_NETWORK` in `NEARBY_DEVICES` for LAN access, SMS OTP hidden for three hours (use SMS Retriever or User Consent), contacts provider hardening.
- Own the merged manifest: remove unwanted library permissions with `tools:node="remove"` and fail CI on new ones.
- Privacy by design: minimise, ask in context, audit with attribution tags, keep the Data safety form true for your SDKs too.
