---
title: Memory & ARC
summary: Reference counting, strong, weak and unowned, retain cycles, leak debugging and object lifetimes.
---

Swift has no garbage collector, so every senior iOS interview checks that you know exactly when objects die. This section covers how ARC counts references, the side table behind weak references, the retain cycles that leak view controllers in real apps, how to find them with the Memory Graph and Instruments, and the less common lifetime tools: autorelease pools, `withExtendedLifetime` and `Unmanaged`.
