---
title: Fix a slow start
question: The app takes four seconds to start. How do you find out why, and what do you change?
summary: "Measure a cold start in a release build on a mid-range phone, split it into phases, then move everything the first screen doesn't need until later."
from:
  ios:
    - performance/performance-and-instruments: "What happens during app launch before `main` runs, and what makes it slow?"
    - performance/performance-and-instruments: "How do you reduce post-main launch time in a large app?"
  android:
    - android-fundamentals/app-startup-and-initialization: "Your app's cold start TTID is 2.8 seconds on a mid-range device. How do you approach it?"
    - performance/startup-performance-and-baseline-profiles: "You added a Baseline Profile and the startup benchmark shows no improvement. What do you check?"
  flutter:
    - performance/performance-optimization: "How do you improve startup time?"
    - flutter-internals/startup-bindings-and-hot-reload: "How does the native splash screen relate to Flutter's first frame?"
  react-native:
    - performance-debugging/startup-time-bundle-size-and-memory: "A cold start takes 3.5 seconds on a mid-range Android phone. How do you bring it down?"
    - architecture/metro-bundler-and-the-build-pipeline: "What are inline requires and why do they help startup?"
checked: 2026-12-24
---

I don't change anything before I have a number I trust: a cold start, in a release build, on a real mid-range or older phone, repeated enough times to give a median. Then I split it into phases: before my code runs, my own setup, the first frame, and real content on screen. Each phase has a different fix. The most common cause is the same everywhere, which is setup work that the first screen doesn't need.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| Before your code runs | dyld loads frameworks, then static initialisers | Process fork, then every content provider | Native start, then the Flutter engine | Native start, then the Hermes runtime |
| How your code is compiled | Ahead of time, always | Partly at install, guided by a Baseline Profile | Ahead of time in release and profile builds | To Hermes bytecode in release builds |
| First tool | App Launch template in Instruments | Macrobenchmark for the number, Perfetto for the reason | `--trace-startup` in profile mode, then native traces | Native traces, then marks and a Hermes profile |
| Usual cause | SDK setup in the app delegate, many dynamic frameworks | SDK setup in `Application.onCreate` and in content providers | Futures awaited before `runApp` | Too many modules evaluated before the first screen |
| When you get it wrong | The watchdog kills the app if launch takes too long | Play marks 5 seconds or more as excessive | The native splash stays until the first frame | A splash or blank screen until the first render |

## iOS

Before `main`, dyld loads my frameworks and runs static initialisers. I reduce that by linking statically or using mergeable libraries, and by removing `+load` work. After `main`, the cost is mostly mine. The crash reporter starts first, in the app delegate. The first screen shows saved rows, and the rest waits.

```swift
final class HomeViewController: UIViewController {
    private var didStartServices = false

    override func viewDidLoad() {
        super.viewDidLoad()
        show(FeedCache.firstRows())            // a small local read, no network
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !didStartServices else { return }
        didStartServices = true
        Task { await DeferredServices.start() }   // analytics, remote config
    }
}
```

The trap is to time launch from process creation. The system can prewarm the process before the user taps, so the number is wrong. I use the App Launch template locally and Xcode Organizer or MetricKit in production.

## Android

Everything from `bindApplication` to the first frame runs in series on the main thread, so I look there in the trace. I remove or defer SDK setup, and I ship a Baseline Profile, so that ART compiles the startup path at install. Four seconds is under the limit that Play marks as excessive, so vitals alone won't warn me.

```kotlin
class MainActivity : ComponentActivity() {
    private val viewModel: HomeViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { HomeRoute(viewModel) }       // rows from Room, no network

        window.decorView.post {
            Looper.myQueue().addIdleHandler {     // the startup frames are done
                DeferredServices.startOnce()      // analytics, remote config
                false                             // run one time
            }
        }
    }
}
```

`ReportDrawnWhen` inside the route marks the moment when real rows are visible, so I can measure that too. The trap is to add the App Startup library and expect background work. It replaces many content providers with one and puts them in order, but its initializers still run on the main thread before `Application.onCreate`.

## Flutter

The native splash stays on screen until Flutter draws its first frame. So engine start, everything I await before `runApp`, and the first build are all splash time. I can't change the engine much, but I can cut the list of awaits to what the first screen really needs.

```dart
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  CrashReporter.start();

  final rows = await FeedCache.firstRows(); // a small local read, no network
  runApp(ShopApp(initialRows: rows));

  await WidgetsBinding.instance.waitUntilFirstFrameRasterized;
  unawaited(Analytics.start());
  unawaited(RemoteConfig.refresh());
}
```

In a native app that embeds Flutter, I also start the engine before the user opens the Flutter screen. The trap is a splash screen written in Flutter. It can't appear before the engine has started, so the user still waits on the native one first. Another is to measure in debug mode, where Dart is compiled on the device.

## React Native

Native setup comes first and has the same fixes as in a native app. Then Hermes maps the bytecode file and evaluates my entry module and everything it imports. Hermes removed parsing, not evaluation. So I load other screens with `React.lazy`, keep module top levels free of work, and check that inline requires are on. The Community CLI turns them on, Expo doesn't by default.

```tsx
export function HomeScreen() {
  const [rows] = useState(() => readCachedRows()); // a small local read, no network

  useEffect(() => {
    const id = requestIdleCallback(
      () => {
        // The module is evaluated here, not at startup.
        import('./deferredServices').then((m) => m.start()).catch(reportError);
      },
      { timeout: 3000 },
    );
    return () => cancelIdleCallback(id);
  }, []);

  return <FeedList rows={rows} />;
}
```

The trap is to say that lazy loading makes the bundle smaller. In a release build the code stays in the same file. What I save is the time to evaluate it.

## Changing platform

- **From iOS to Android:** the same build can start fast or slowly, depending on what ART has compiled. Always say which compilation mode you measured.
- **From Android to iOS:** there is no profile to ship. The number of dynamic frameworks matters instead, before any of your code runs.
- **From native to Flutter or React Native:** you now have two startups, one after the other. If the native part takes 700 ms, no Dart or JavaScript change will remove it.
- **From Flutter to React Native:** importing a file has a cost. A Dart import runs nothing, while a JavaScript import runs the top level of that module.

## What a lead adds

Four seconds becomes two through a few large removals, and it grows back through many small additions. So I set a budget per phase, give it an owner, run a startup benchmark on a fixed device every night, and ask every new SDK why it must run before the first frame. I put the target on the time to real content, because an empty first frame is easy to make fast and helps nobody.
