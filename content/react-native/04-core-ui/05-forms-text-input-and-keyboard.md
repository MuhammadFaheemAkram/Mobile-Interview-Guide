---
title: Forms, TextInput & the Keyboard
summary: How TextInput synchronises native text with React state, controlled versus uncontrolled inputs, building validated forms with react-hook-form and zod, focus chains and submitBehavior, and handling the keyboard on both platforms with react-native-keyboard-controller.
level: advanced
tags: [react-native, forms, textinput, keyboard, react-hook-form, zod, accessibility]
checked: 2026-12-23
---

## Overview

Forms are where users give an app their money, their passwords and their patience. In React Native they are also where three systems meet: React state, a native text field that owns the cursor and the IME, and a software keyboard that the operating system animates over (or into) your layout. Each has its own timing, and most form bugs come from the gaps between them: a cursor that jumps, a submit button hidden under the keyboard, a field that loses focus on every keystroke, a validation message that appears while the user is still typing.

Interviewers use forms to check whether you understand:

- **Controlled versus uncontrolled** inputs, and the cost of round-tripping every keystroke through JavaScript.
- **Form state at scale**: why a 20-field form should not keep each field in `useState`, and how `react-hook-form` with a `zod` schema keeps re-renders low and types honest.
- **Focus management**: moving to the next field, keeping the keyboard up, `submitBehavior` (which replaced `blurOnSubmit`, removed in React Native 0.89).
- **Keyboard handling**: why `KeyboardAvoidingView` is fragile, how Android edge-to-edge changed `adjustResize`, and why `react-native-keyboard-controller` has become the standard (React Native 0.88 deprecated `InputAccessoryView` in its favour).
- **Platform details**: keyboard types, autofill, one-time codes, secure entry, accessibility.

This topic covers forms and the keyboard. The core `TextInput` component itself is introduced in the core components topic, and state libraries in the state management section.

## How it works under the hood

### TextInput is a native text field with a React mirror

`TextInput` renders a real platform control: `UITextField` (single line) or `UITextView` (multiline) on iOS, an `EditText` on Android. The native control owns the text while the user types: the cursor, selection, autocorrect, the IME composition for languages such as Chinese or Japanese, and spell-check underlines all live natively.

React sees the text through events. Each change fires `onChange` (with `nativeEvent.text`) and `onChangeText` (just the string) on the JS thread. What happens next depends on whether the input is controlled.

### Controlled inputs: a round trip per keystroke

A **controlled** input passes `value`. The data flow per keystroke is:

```mermaid
sequenceDiagram
  participant N as Native field
  participant J as JS thread
  participant F as Fabric
  N->>N: user types, text changes natively first
  N->>J: onChangeText event with new text
  J->>J: setState, React re-renders the form
  J->>F: commit new value prop
  F->>N: apply value if it differs from native text
```

The native field already shows the new character before JavaScript hears about it. When React commits, the native side compares the incoming `value` with what it has. To avoid a slow JS response overwriting newer keystrokes, the native side tags changes with an event counter and ignores a `value` that answers an older event.

Consequences:

- If your handler **transforms** the text (upper-casing, masking a card number), the native field first shows the raw text, then React's transformed text replaces it. On a busy JS thread that is visible as flicker or a jumping cursor.
- If the JS thread is blocked, typing still works (native owns it), but any logic tied to the value lags.
- Every keystroke re-renders the component that owns the state. In a large form whose state lives at the top, that is the whole form.

### Uncontrolled inputs

An **uncontrolled** input passes `defaultValue` (or nothing) and lets the native field own the text. You read the latest text from `onChangeText` into a ref, or read it on submit. No re-render per keystroke and no flicker. You can still clear it imperatively with `ref.current?.clear()`, or reset it to a new `defaultValue` by changing its `key`, which remounts the field.

`react-hook-form` is built around the uncontrolled idea: it stores values in a ref-backed store outside React state and re-renders only the components that subscribed to what changed (an error message, the submit button's disabled state).

> [!NOTE]
> **Coming from Flutter or iOS:** an uncontrolled `TextInput` plus a ref is close to Flutter's `TextEditingController` or a `UITextField` you read on submit: the control owns the text. A controlled `TextInput` is close to SwiftUI's `TextField(text: $binding)`, where every keystroke writes state and re-evaluates the view. `react-hook-form` plays the role of Flutter's `Form` with a `GlobalKey<FormState>`: one object that validates, resets and submits a group of fields.

### Where the keyboard goes

The keyboard is a system window, not part of your layout, and the platforms differ:

- **iOS**: the keyboard always overlays the app window. The app gets `keyboardWillShow` and `keyboardWillHide` notifications with the final frame, animation duration and curve, and must move its own content.
- **Android**: historically the window's `windowSoftInputMode` decided: `adjustResize` shrank the window so Flexbox reflowed above the keyboard, `adjustPan` slid the whole window up. Apps that draw **edge-to-edge** (required when targeting Android 15 and later, and the default in recent React Native templates) no longer get that automatic resize: the app receives IME insets and must apply them itself. Android also only emits `keyboardDidShow` and `keyboardDidHide` from React Native's `Keyboard` module, not the "will" events.

React Native's built-in `KeyboardAvoidingView` listens to `Keyboard` events and changes its own `height`, `padding` or `position` once per event. It does not track the keyboard frame by frame, it needs a manual `keyboardVerticalOffset` for headers, and the right `behavior` differs per platform. That is why it breaks so often in real apps.

### react-native-keyboard-controller

`react-native-keyboard-controller` (included in Expo Go, recommended by Expo's keyboard guide, version 1.25 at the end of 2026) solves the problem natively:

- It reports the keyboard's position **on every frame** on both platforms (on Android through the `WindowInsetsAnimation` APIs), exposed as Reanimated shared values, so your UI moves exactly with the keyboard. Reanimated is a required peer dependency.
- It gives Android the `keyboardWillShow` and `keyboardWillHide` style events that it lacks.
- It ships components that cover the common cases: `KeyboardAwareScrollView` (scrolls the focused input into view, with `bottomOffset`), `KeyboardAvoidingView` (a reworked drop-in), `KeyboardStickyView` (a composer bar that rides on top of the keyboard), `KeyboardToolbar` (previous, next and done buttons), `KeyboardChatScrollView` for chat, and `OverKeyboardView` and `KeyboardExtender` for content over or attached to the keyboard.
- An imperative `KeyboardController` API: `dismiss()`, `setFocusTo('next' | 'prev')`, and helpers to preload the keyboard so the first focus is faster.
- Hooks such as `useReanimatedKeyboardAnimation` (height and progress shared values) and `useKeyboardHandler` (per-frame worklet callbacks).

It requires a `KeyboardProvider` near the root of the app.

### Focus and the return key

Focus is imperative: you hold refs to inputs and call `focus()` and `blur()`. The return key is configured with `returnKeyType` (or the web-aligned `enterKeyHint`) and handled in `onSubmitEditing`. What the return key does to focus is set by `submitBehavior`:

| `submitBehavior` | Effect when return is pressed | Default for |
| --- | --- | --- |
| `'blurAndSubmit'` | Fires `onSubmitEditing`, then blurs (keyboard may close) | Single-line inputs |
| `'submit'` | Fires `onSubmitEditing`, keeps focus | Nothing by default |
| `'newline'` | Inserts a newline, no submit | Multiline inputs |

For a field-to-field chain, use `submitBehavior="submit"` on every field except the last, and focus the next one in `onSubmitEditing`. That keeps the keyboard up between fields instead of dismissing and re-presenting it. `blurOnSubmit`, the older boolean, was deprecated and then removed in React Native 0.89.

### Keyboard types and autofill

| Purpose | Props |
| --- | --- |
| Email | `keyboardType="email-address"` or `inputMode="email"`, `autoCapitalize="none"`, `autoComplete="email"`, `textContentType="emailAddress"` (iOS) |
| New password | `secureTextEntry`, `autoComplete="new-password"`, `textContentType="newPassword"` |
| Existing password | `secureTextEntry`, `autoComplete="current-password"`, `textContentType="password"` |
| One-time code from SMS | `autoComplete="one-time-code"` (Android: `sms-otp`), `textContentType="oneTimeCode"`, `inputMode="numeric"` |
| Phone | `inputMode="tel"`, `autoComplete="tel"` |
| Amounts | `inputMode="decimal"` (shows the locale's decimal separator) |

`inputMode` and `enterKeyHint` are the web-aligned props; `keyboardType` and `returnKeyType` remain. Correct autofill hints are a real conversion lever: password managers and the iOS and Android one-time code suggestions only appear with them.

## Code examples

### Controlled versus uncontrolled

```tsx
import { useRef, useState } from 'react';
import { Button, TextInput, View, type TextInputInstance } from 'react-native';

// Controlled: React state is the source of truth. Re-renders on every keystroke.
export function ControlledSearch({ onSearch }: { onSearch: (query: string) => void }) {
  const [query, setQuery] = useState('');
  return (
    <View>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search"
        returnKeyType="search"
        onSubmitEditing={() => onSearch(query)}
      />
      {/* Live UI that depends on the value is the reason to control it. */}
      <Button title="Clear" disabled={query.length === 0} onPress={() => setQuery('')} />
    </View>
  );
}

// Uncontrolled: the native field owns the text. No render per keystroke.
export function UncontrolledNote({ onSave }: { onSave: (text: string) => void }) {
  const text = useRef('');
  const input = useRef<TextInputInstance>(null);     // the ref type since React Native 0.87
  return (
    <View>
      <TextInput
        ref={input}
        defaultValue=""
        multiline
        onChangeText={(value) => {
          text.current = value;      // keep the latest text without re-rendering
        }}
      />
      <Button
        title="Save"
        onPress={() => {
          onSave(text.current);
          input.current?.clear();    // imperative reset of the native field
          text.current = '';
        }}
      />
    </View>
  );
}
```

### A reusable, typed field for react-hook-form

`react-hook-form`'s `register` targets DOM inputs; in React Native you connect fields with `Controller` (or `useController`). A generic wrapper keeps every field consistent.

```tsx
import { useCallback, type Ref } from 'react';
import { Text, TextInput, View, type TextInputInstance, type TextInputProps } from 'react-native';
import { useController, type Control, type FieldPath, type FieldValues } from 'react-hook-form';

type FormTextFieldProps<T extends FieldValues> = {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  // React 19: ref is an ordinary prop, so no forwardRef wrapper is needed.
  ref?: Ref<TextInputInstance>;
} & Omit<TextInputProps, 'value' | 'onChangeText' | 'onBlur' | 'defaultValue'>;

export function FormTextField<T extends FieldValues>({ control, name, label, ref, ...inputProps }: FormTextFieldProps<T>) {
  // Subscribes only to this field: typing here does not re-render other fields.
  const { field, fieldState } = useController({ control, name });
  const fieldRef = field.ref;                 // stable, while field changes with the value
  const labelId = `${String(name)}-label`;

  // Give the native input to both the form (for setFocus and focus on error)
  // and the caller (for a manual focus chain).
  const setRefs = useCallback(
    (node: TextInputInstance | null) => {
      fieldRef(node);
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [fieldRef, ref],
  );

  return (
    <View style={{ marginBottom: 16 }}>
      <Text nativeID={labelId}>{label}</Text>
      <TextInput
        {...inputProps}
        ref={setRefs}
        value={field.value ?? ''}
        onChangeText={field.onChange}
        onBlur={field.onBlur}
        accessibilityLabel={label}
        accessibilityLabelledBy={labelId}       // Android: link to the visible label
        accessibilityHint={fieldState.error?.message}
        style={[
          {
            borderWidth: 1,
            borderColor: fieldState.invalid ? '#c62828' : '#ccc',
            borderRadius: 8,
            padding: 12,
          },
          inputProps.style,
        ]}
      />
      {fieldState.error ? (
        <Text style={{ color: '#c62828', marginTop: 4 }} accessibilityLiveRegion="polite">
          {fieldState.error.message}
        </Text>
      ) : null}
    </View>
  );
}
```

The caller's props are spread first, so the wiring to the form always wins. The merged ref means `setFocus('email')` from the form and `emailRef.current?.focus()` from a focus chain both reach the same native input.

### A sign-up form: zod schema, focus chain, keyboard handling

```tsx
import { useRef } from 'react';
import { ActivityIndicator, Pressable, Text, type TextInputInstance } from 'react-native';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { KeyboardAwareScrollView, KeyboardToolbar } from 'react-native-keyboard-controller';
import { FormTextField } from './FormTextField';

// zod 4 syntax. One schema gives runtime validation and the TypeScript type.
const signUpSchema = z
  .object({
    name: z.string().trim().min(2, 'Enter your full name'),
    email: z.email('Enter a valid email address'),
    password: z.string().min(12, 'Use at least 12 characters'),
    confirmPassword: z.string(),
  })
  .refine((values) => values.password === values.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

type SignUpValues = z.infer<typeof signUpSchema>;

export function SignUpScreen({ signUp }: { signUp: (values: SignUpValues) => Promise<void> }) {
  const {
    control,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<SignUpValues>({
    resolver: zodResolver(signUpSchema),
    mode: 'onTouched',            // validate after first blur, then on change
    defaultValues: { name: '', email: '', password: '', confirmPassword: '' },
  });

  const emailRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);
  const confirmRef = useRef<TextInputInstance>(null);
  const inFlight = useRef(false);

  const submit = handleSubmit(async (values) => {
    try {
      await signUp(values);
    } catch (error) {
      // Map server-side validation back onto the field.
      if (error instanceof Error && error.message === 'EMAIL_TAKEN') {
        setError('email', { message: 'An account already uses this email' }, { shouldFocus: true });
      } else {
        setError('root', { message: 'Something went wrong. Try again.' });
      }
    }
  });

  const onSubmit = async () => {
    // A ref flips at once; isSubmitting only blocks a second tap after a re-render.
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await submit();
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <>
      <KeyboardAwareScrollView bottomOffset={24} contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
        <FormTextField
          control={control}
          name="name"
          label="Full name"
          autoComplete="name"
          textContentType="name"
          returnKeyType="next"
          submitBehavior="submit"                       // keep the keyboard up
          onSubmitEditing={() => emailRef.current?.focus()}
        />
        <FormTextField
          control={control}
          name="email"
          label="Email"
          ref={emailRef}
          inputMode="email"
          autoCapitalize="none"
          autoComplete="email"
          textContentType="emailAddress"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        <FormTextField
          control={control}
          name="password"
          label="Password"
          ref={passwordRef}
          secureTextEntry
          autoComplete="new-password"
          textContentType="newPassword"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => confirmRef.current?.focus()}
        />
        <FormTextField
          control={control}
          name="confirmPassword"
          label="Confirm password"
          ref={confirmRef}
          secureTextEntry
          autoComplete="new-password"
          textContentType="newPassword"
          returnKeyType="done"
          submitBehavior="blurAndSubmit"                // last field: submit and close
          onSubmitEditing={onSubmit}
        />
        {errors.root ? (
          <Text accessibilityLiveRegion="polite" style={{ color: '#c62828', marginBottom: 8 }}>
            {errors.root.message}
          </Text>
        ) : null}
        <Pressable
          onPress={onSubmit}
          disabled={isSubmitting}
          accessibilityRole="button"
          accessibilityState={{ disabled: isSubmitting, busy: isSubmitting }}
          style={{ backgroundColor: '#1a73e8', padding: 14, borderRadius: 8, alignItems: 'center' }}
        >
          {isSubmitting ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff' }}>Create account</Text>}
        </Pressable>
      </KeyboardAwareScrollView>
      {/* Previous, next and done buttons above the keyboard on both platforms. */}
      <KeyboardToolbar />
    </>
  );
}
```

With `KeyboardToolbar` present, many teams drop the manual ref chain and rely on `KeyboardController.setFocusTo('next')`, which walks the inputs in order.

### App root: KeyboardProvider

```tsx
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { RootNavigator } from './navigation/RootNavigator';

export default function App() {
  return (
    <SafeAreaProvider>
      {/* Required by every keyboard-controller component and hook. */}
      <KeyboardProvider>
        <RootNavigator />
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}
```

### A chat composer that rides on the keyboard

```tsx
import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export function Composer({ onSend }: { onSend: (text: string) => void }) {
  const [draft, setDraft] = useState('');
  const insets = useSafeAreaInsets();

  return (
    // Follows the keyboard frame by frame. When closed it sits above the home indicator.
    <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
      <View style={{ flexDirection: 'row', padding: 8, paddingBottom: 8 + insets.bottom, gap: 8 }}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="Message"
          multiline                                   // return inserts a newline by default
          style={{ flex: 1, maxHeight: 120, borderWidth: 1, borderRadius: 20, paddingHorizontal: 12 }}
          accessibilityLabel="Message"
        />
        <Pressable
          disabled={draft.trim().length === 0}
          onPress={() => {
            onSend(draft.trim());
            setDraft('');
          }}
          accessibilityRole="button"
        >
          <Text>Send</Text>
        </Pressable>
      </View>
    </KeyboardStickyView>
  );
}
```

### Animating custom UI with the keyboard

```tsx
import type { ReactNode } from 'react';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';

export function FloatingAction({ children }: { children: ReactNode }) {
  // Shared values updated every frame on the UI thread: no JS work while the keyboard moves.
  const { height } = useReanimatedKeyboardAnimation();

  const style = useAnimatedStyle(() => ({
    // height is 0 when closed and negative while open (it moves content up).
    transform: [{ translateY: height.value }],
  }));

  return <Animated.View style={[{ position: 'absolute', right: 16, bottom: 24 }, style]}>{children}</Animated.View>;
}
```

### A one-time code field

```tsx
import { TextInput } from 'react-native';

export function OneTimeCodeInput({ onComplete }: { onComplete: (code: string) => void }) {
  return (
    <TextInput
      inputMode="numeric"
      maxLength={6}
      // iOS suggests the code from Messages; Android from SMS Retriever or autofill.
      textContentType="oneTimeCode"
      autoComplete="one-time-code"
      autoFocus
      accessibilityLabel="Verification code"
      onChangeText={(text) => {
        const digits = text.replace(/\D/g, '');
        if (digits.length === 6) onComplete(digits);
      }}
      style={{ fontSize: 28, letterSpacing: 12, textAlign: 'center' }}
    />
  );
}
```

A single hidden input with six drawn boxes is more robust than six separate inputs: autofill, paste and deletion just work, and screen readers announce one field.

## Pitfalls and interview traps

> [!TRAP]
> Defining a field component inside the screen component: `function Screen() { const Field = () => <TextInput ... />; return <Field /> }`. Every render creates a new component type, React unmounts and remounts the input, and the keyboard closes after each keystroke. Define components at module level.

> [!TRAP]
> "`KeyboardAvoidingView` with `behavior="padding"` fixes the keyboard everywhere." It reacts once per keyboard event, needs a `keyboardVerticalOffset` equal to any header above it, behaves differently on iOS and Android, and was broken with Android edge-to-edge until React Native 0.86. In 2026 the answer is `react-native-keyboard-controller`, and React Native 0.88 deprecated `InputAccessoryView` in its favour.

> [!TRAP]
> Masking or transforming text in a controlled `onChangeText` and seeing flicker or the cursor land in the wrong place. The native field already shows the raw character; React's formatted value replaces it a moment later. Format on blur, use a masking library that sets selection correctly, or keep the field uncontrolled and validate on submit.

> [!WARNING]
> Tapping the submit button closes the keyboard but does not press the button. A `ScrollView` with the default `keyboardShouldPersistTaps="never"` consumes the first tap to dismiss the keyboard. Set `keyboardShouldPersistTaps="handled"` on scroll containers that hold forms.

> [!TRAP]
> Keeping a 20-field form in one `useState` object at the top of the screen. Every keystroke re-renders every field and the validation summary. Use `react-hook-form` (per-field subscriptions), or at least split state so each field owns its own.

> [!WARNING]
> Using `blurOnSubmit={false}` from older tutorials. It was deprecated and is removed in React Native 0.89. Use `submitBehavior="submit"`.

> [!TRAP]
> Validating on every change from the first keystroke ("Invalid email" while the user has typed one letter). Use `mode: 'onTouched'` or `onBlur` so errors appear after the user leaves a field, then update live while they fix it.

> [!WARNING]
> Forgetting autofill hints. Without `autoComplete` and `textContentType`, password managers and SMS code suggestions do not appear, and iOS may offer to save a password into the wrong field. These hints measurably affect sign-up and sign-in conversion.

## Interview questions

### Q1. What is the difference between a controlled and an uncontrolled `TextInput`?

A controlled input receives its text from React through `value` and reports changes through `onChangeText`; React state is the source of truth, and every keystroke causes a state update and a re-render. An uncontrolled input lets the native field own the text: you pass `defaultValue` (or nothing) and read the text from `onChangeText` into a ref or on submit, without re-rendering.

Mechanically, the native field always changes first. With a controlled input, React's committed `value` is then compared with the native text and applied if it differs, with an event counter to ignore stale values. So control costs a JS round trip per keystroke and can flicker if you transform the value. I use controlled inputs when the UI depends on the value live (a search that filters as you type, a character counter, enabling a button), and uncontrolled or `react-hook-form`-managed inputs for forms that only need the value on blur or submit.

### Q2. Why does the keyboard close after every keystroke in this form?

```tsx
function ProfileForm() {
  const [name, setName] = useState('');
  const NameField = () => <TextInput value={name} onChangeText={setName} />;
  return <NameField />;
}
```

`NameField` is declared inside `ProfileForm`, so every render creates a new function and therefore a new component type. When `setName` re-renders `ProfileForm`, React sees a different type at that position, unmounts the old `TextInput` and mounts a new one. The native field is destroyed, so focus and the keyboard are lost.

Fix: declare the component at module level and pass `value` and `onChangeText` as props, or inline the `TextInput` directly. The general rule is never to define components inside other components; it also destroys state and costs performance in lists.

### Q3. How does `react-hook-form` avoid re-rendering the whole form, and how do you use it in React Native?

It keeps field values in a mutable store held by the form object, outside React state. Components subscribe to exactly what they need: `useController` subscribes one field to its value and error, `useWatch` to specific values, `formState` is a proxy that tracks which properties you read (reading `isSubmitting` subscribes to it, not reading `errors` means error changes do not re-render you). Typing in one field re-renders that field only.

In React Native there is no DOM input for `register` to attach to, so fields connect through `Controller` or `useController`, wiring `field.value`, `field.onChange`, `field.onBlur` and `field.ref` into `TextInput`. Validation comes from a resolver, typically `zodResolver(schema)`. I build one typed `FormTextField` wrapper so every field gets the same label, error text, accessibility wiring and styling, and screens only declare names and input types.

### Q4. Why pair `react-hook-form` with zod? What does the schema give you?

A zod schema is a runtime validator and a TypeScript type in one: `z.infer<typeof schema>` gives the form values type, so the fields, the submit handler and the API call agree. The same schema can validate the API request on the server or be shared from a package, so client and server rules do not drift.

It also expresses cross-field rules (`refine` for matching passwords, `superRefine` for conditional fields), transformations (trimming, coercing numbers from text input) and clear messages. In zod 4 there are top-level format validators such as `z.email()`. With `zodResolver`, `react-hook-form` runs the schema at the times set by `mode` and maps issues to fields by path.

> [!SENIOR]
> I keep schemas next to the API layer, not inside screens, and treat them as the contract. When the backend publishes OpenAPI, generating zod schemas from it means a renamed field breaks the build instead of a production form. For forms whose input and output types differ (a text field parsed to a number), I type the form with the schema's input type and the submit handler with its output type, so transformations stay honest.

### Q5. How do you move focus from one field to the next without the keyboard flickering?

Hold a ref to each `TextInput`. On every field except the last, set `returnKeyType="next"` (or `enterKeyHint="next"`), `submitBehavior="submit"`, and in `onSubmitEditing` call `nextRef.current?.focus()`. `submitBehavior="submit"` fires the submit event without blurring, so the keyboard stays up and focus moves directly; the default for single-line inputs is `blurAndSubmit`, which blurs first and can make the keyboard dismiss and reappear.

On the last field, use `returnKeyType="done"` with `blurAndSubmit` and call the form's submit. With `react-native-keyboard-controller`, `KeyboardToolbar` gives previous, next and done buttons, and `KeyboardController.setFocusTo('next')` moves through inputs in order without maintaining a ref chain by hand.

### Q6. Why is `KeyboardAvoidingView` considered fragile, and what do you use instead?

It listens to React Native's `Keyboard` events and adjusts its own height, padding or position once per event. That has several problems: it does not follow the keyboard frame by frame, so it can jump; it only knows its own position, so you must pass `keyboardVerticalOffset` equal to any navigation header above it; the right `behavior` differs per platform; Android emits only "did" events, so it reacts late; and with Android edge-to-edge the old `adjustResize` assumptions no longer hold.

I use `react-native-keyboard-controller`: `KeyboardProvider` at the root, `KeyboardAwareScrollView` for forms (it scrolls the focused input into view with a `bottomOffset`), `KeyboardStickyView` for composers, `KeyboardToolbar` for navigation between fields, and its shared values for custom animations. It tracks the keyboard on every frame on both platforms. React Native 0.88 deprecated `InputAccessoryView` in favour of it, which shows where the ecosystem has settled.

### Q7. How does keyboard behaviour differ between iOS and Android?

On iOS the keyboard always overlays the window. Apps get "will show" and "will hide" notifications with the final frame and the animation curve, and must move content themselves. In UIKit you would observe `keyboardWillChangeFrameNotification` or use `keyboardLayoutGuide`; SwiftUI avoids the keyboard automatically for many layouts.

On Android, `windowSoftInputMode` historically resized (`adjustResize`) or panned (`adjustPan`) the window. Edge-to-edge apps, which Android 15 and later require when targeting their SDK levels, receive the keyboard as an IME inset instead and must apply it. Android has no "will" events in React Native's `Keyboard` module, only `keyboardDidShow` and `keyboardDidHide`. That is why one cross-platform layer (`react-native-keyboard-controller`) that normalises both into per-frame values is so valuable.

> [!NOTE]
> **Coming from Flutter or iOS:** Flutter's `Scaffold` reads `MediaQuery.viewInsets.bottom` and resizes the body (`resizeToAvoidBottomInset`). `react-native-keyboard-controller` gives you the equivalent of `viewInsets.bottom` as an animated value on both platforms, plus ready-made views for the common layouts.

### Q8. Why does tapping a button below a focused input only dismiss the keyboard?

Because the button is inside a `ScrollView` (or `FlatList`) whose `keyboardShouldPersistTaps` defaults to `"never"`: the first tap outside the input is consumed to dismiss the keyboard. The user has to tap twice.

Set `keyboardShouldPersistTaps="handled"` on the scroll container: taps that a child handles (your button) go through, and taps on empty space still dismiss. `"always"` keeps the keyboard up for all taps, which is rarely what you want. `KeyboardAwareScrollView` accepts the same prop. If you dismiss explicitly, use `Keyboard.dismiss()` or `KeyboardController.dismiss()`.

### Q9. How would you implement live input masking, for example a card number formatted as `4242 4242 4242 4242`?

The naive controlled approach (`onChangeText={(t) => setValue(format(t))}`) shows the raw character first and then the formatted value, and inserting spaces can leave the cursor one character off, which breaks editing in the middle. Robust masking has to compute the new selection as well as the new text and set both.

Options: use a well-maintained mask library that handles selection; format on blur and keep raw digits while typing; or for card numbers, show grouped digits with letter spacing in a custom-drawn field over a hidden numeric input. Whatever the choice, store the unformatted value in form state and format for display, so validation and submission never parse formatted strings. And for real card entry, prefer the payment provider's native card field, which keeps card data out of your JavaScript and your compliance scope.

### Q10. When should form validation run?

Errors should appear when they help, not while the user is still typing. The common choice is `mode: 'onTouched'` in `react-hook-form`: validate a field after it first loses focus, then re-validate on each change so the error disappears as soon as it is fixed. Validate everything on submit, focus the first invalid field (`shouldFocusError` is on by default when the field's `ref` is wired), and announce errors to screen readers.

Some rules need the server: email already taken, promo code invalid. Validate those on blur with debouncing and cancellation of stale requests, or on submit, and map server errors back to fields with `setError`. Never trust client validation alone; it is for user experience, not security.

### Q11. How do you make a form accessible?

Each input needs an accessible name: a visible label linked with `accessibilityLabelledBy` (Android) or an `accessibilityLabel`, not only a placeholder, which disappears and is often read poorly. Errors should be announced: render the message near the field, mark the field invalid, and use a polite live region or `AccessibilityInfo.announceForAccessibility` after a failed submit. Focus the first invalid field on submit.

Touch targets should be at least 44 by 44 points. Respect Dynamic Type and font scaling, so labels and inputs must grow without clipping. The submit button should expose `accessibilityRole="button"` and `accessibilityState` for disabled and busy. Test with VoiceOver and TalkBack: tab order follows layout order, so complex layouts may need explicit ordering. Accessibility is covered more broadly in the accessibility and localisation topic.

### Q12. How do you support password managers and one-time code autofill?

Set the hints precisely. For sign-in: email or username with `autoComplete="email"` or `"username"` and `textContentType="username"`, password with `autoComplete="current-password"` and `textContentType="password"`. For sign-up: `new-password` and `newPassword`, which lets iOS and password managers suggest a strong password. For SMS codes: `textContentType="oneTimeCode"` and `autoComplete="one-time-code"` (or `sms-otp` on Android).

Beyond props, iOS password autofill for your domain needs the Associated Domains entitlement with `webcredentials:` and the `apple-app-site-association` file, and Android needs Digital Asset Links, the same files used by universal links and app links (covered in the deep links topic). Passkeys are increasingly the better answer for sign-in and use the same associations.

### Q13. What does this print when the user types "a" and then "b"?

```tsx
function Counter() {
  const [text, setText] = useState('');
  console.log('render', text);
  return (
    <TextInput
      value={text}
      onChangeText={(next) => {
        setText(next);
        console.log('changed', text, next);
      }}
    />
  );
}
```

Ignoring Strict Mode double renders: `render ""` on mount; after "a": `changed "" "a"` then `render "a"`; after "b": `changed "a" "ab"` then `render "ab"`. Inside the handler, `text` is the value from the render that created the handler, a snapshot, so it lags by one keystroke. `setText` schedules a re-render; it does not mutate the variable.

The practical point: if you need the latest value inside the handler, use `next`, not `text`. If several updates depend on the previous value, use the updater form. This is the state snapshot rule from the state and render cycle topic applied to inputs.

### Q14. How would you build a multi-step form (for example an onboarding wizard) with validation per step?

One form instance for the whole flow, so values persist across steps and one schema describes the final shape. Each step validates only its own fields with `trigger(['email', 'password'])` before moving on. The steps can be screens in a stack (so back works naturally and each step is deep-linkable) with the form provided through `FormProvider` above the stack, or sub-views of one screen when the flow is short.

Persist the draft (MMKV or another fast store) on change with a debounce, so a killed app resumes where the user left. Keep server side effects at the end, or make each step's side effect idempotent. Per-step zod schemas are best defined first and merged for the final submit. `schema.pick` also works, but only on a plain object schema: zod 4 throws when the schema has a refinement such as the matching-passwords rule, so add refinements last.

> [!SENIOR]
> In a production onboarding flow I also think about analytics (drop-off per step), experiments (steps reordered by flags), and resumption across devices. Putting the step order in configuration rather than navigation code, with each step a self-contained component bound to a slice of the schema, is what lets product iterate without rewriting the flow.

### Q15. Should you use React 19 Actions and `useActionState` for forms in React Native?

They work in React Native, because Actions are a React feature, not a DOM feature: `useActionState` gives you a pending flag and the result of an async action, and `useOptimistic` lets you show the optimistic result. What does not apply is the DOM `<form action={...}>` integration, because React Native has no `form` element.

For a simple form (a single field, a comment box), `useActionState` with a submit button is a clean, dependency-free option. For forms with many fields, per-field validation timing, dirty tracking, arrays of fields and focus on error, `react-hook-form` still provides much more. Concurrent React features are covered in the concurrent React topic.

### Q16. A text field in a long list loses its typed text when you scroll away and back. Why?

Because the list virtualises: when the row leaves the render window, FlatList unmounts it, and the native field and any local state go with it. If the list is FlashList, the opposite happens: the cell is reused, so the typed text can appear in another row.

The fix is the same for both: keep drafts outside the row, keyed by item id (form state, a store, or a parent map), and render each input with its draft as `value` or `defaultValue`. For very long editable lists, consider whether the editing should happen in a dedicated screen or sheet instead.

### Q17. How do you test forms?

Component tests with React Native Testing Library: render the screen, type with `userEvent.type` (which simulates focus, key presses and blur), press submit, and assert on visible error text and on the submit handler's arguments. Query by label or role as a user would, which also checks accessibility. Test schemas separately as plain unit tests, because they are pure functions and carry most of the rules.

End-to-end tests (Detox or Maestro) cover the keyboard and focus chain on real devices: that the submit button is reachable with the keyboard open, that next moves focus, that autofill hints do not break input. Testing is covered in the testing topics.

### Q18. How do you decide where form state lives in a large app?

Form state is a kind of state of its own: short-lived, owned by one flow, needing validation and dirty tracking. It should live in a form library scoped to the screen or flow, not in global stores such as Redux or Zustand. Putting every keystroke in a global store adds re-renders, devtools noise and coupling.

What crosses that boundary is deliberate: initial values come from server state (TanStack Query or a repository), drafts are persisted explicitly if needed, and the submit result updates server state through a mutation. That separation of local, form, server and global state is the decision framework from the state management landscape topic.

## Problem solving

### Problem 1: Fix the login form

```tsx
export function Login({ login }: { login: (email: string, password: string) => Promise<void> }) {
  const [form, setForm] = useState({ email: '', password: '' });
  return (
    <ScrollView>
      <KeyboardAvoidingView behavior="padding">
        <TextInput placeholder="Email" value={form.email} onChangeText={(email) => setForm({ ...form, email })} />
        <TextInput placeholder="Password" value={form.password} onChangeText={(password) => setForm({ ...form, password })} blurOnSubmit={false} />
        <Button title="Log in" onPress={() => login(form.email, form.password)} />
      </KeyboardAvoidingView>
    </ScrollView>
  );
}
```

List the problems and rewrite it.

#### Solution

Problems: `blurOnSubmit` no longer exists in React Native 0.89; no keyboard types, autofill hints, `secureTextEntry` or `autoCapitalize="none"` on the email; no labels for accessibility; tapping the button with the keyboard open needs two taps because the `ScrollView` does not persist taps; `KeyboardAvoidingView` inside a `ScrollView` with no offset is unreliable; `setForm({ ...form, ... })` reads a possibly stale snapshot; no submission state, so double taps send two requests; no error handling, so a rejected `login` is an unhandled rejection.

```tsx
import { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, type TextInputInstance } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

export function Login({ login }: { login: (email: string, password: string) => Promise<void> }) {
  // Uncontrolled: values only matter on submit.
  const email = useRef('');
  const password = useRef('');
  const passwordRef = useRef<TextInputInstance>(null);
  const inFlight = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    // A ref, not the state: two taps can arrive before the next render.
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await login(email.current.trim(), password.current);
    } catch (e) {
      // Only blame the credentials when the server did; offline is not a wrong password.
      const rejected = e instanceof Error && e.message === 'INVALID_CREDENTIALS';
      setError(rejected ? 'Email or password is incorrect' : 'Could not log in. Check your connection and try again.');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <KeyboardAwareScrollView keyboardShouldPersistTaps="handled" bottomOffset={24} contentContainerStyle={{ padding: 16, gap: 12 }}>
      <TextInput
        accessibilityLabel="Email"
        placeholder="Email"
        inputMode="email"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="username"
        returnKeyType="next"
        submitBehavior="submit"
        onChangeText={(value) => (email.current = value)}
        onSubmitEditing={() => passwordRef.current?.focus()}
      />
      <TextInput
        ref={passwordRef}
        accessibilityLabel="Password"
        placeholder="Password"
        secureTextEntry
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        submitBehavior="blurAndSubmit"
        onChangeText={(value) => (password.current = value)}
        onSubmitEditing={submit}
      />
      {error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: '#c62828' }}>
          {error}
        </Text>
      ) : null}
      <Pressable onPress={submit} disabled={submitting} accessibilityRole="button" accessibilityState={{ disabled: submitting, busy: submitting }}>
        {submitting ? <ActivityIndicator /> : <Text>Log in</Text>}
      </Pressable>
    </KeyboardAwareScrollView>
  );
}
```

This assumes `KeyboardProvider` at the app root. For a sign-up form with several validated fields, move to `react-hook-form` with a zod schema as in the code examples.

### Problem 2: A debounced, cancellable "username available" check

Write a hook that validates username availability as the user types: wait 400 ms after typing stops, cancel any in-flight request when the text changes, and ignore stale responses.

#### Solution

```tsx
import { useEffect, useState } from 'react';

type Availability = { status: 'idle' | 'checking' | 'available' | 'taken' | 'error' };

export function useUsernameAvailability(
  username: string,
  check: (name: string, signal: AbortSignal) => Promise<boolean>,
): Availability {
  const name = username.trim();
  // The answer is stored with the name it belongs to.
  const [result, setResult] = useState<Availability & { name: string }>({ name: '', status: 'idle' });

  useEffect(() => {
    if (name.length < 3) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const available = await check(name, controller.signal);
        // check() must pass the signal to fetch, so an aborted request rejects here.
        if (controller.signal.aborted) return;
        setResult({ name, status: available ? 'available' : 'taken' });
      } catch {
        if (controller.signal.aborted) return;   // superseded by newer input
        setResult({ name, status: 'error' });
      }
    }, 400);

    // Runs when the name changes or the component unmounts.
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [name, check]);

  if (name.length < 3) return { status: 'idle' };
  // Derived, so "available" for the previous name never shows for the new one.
  return { status: result.name === name ? result.status : 'checking' };
}
```

The effect cleanup is the whole trick: each new value clears the pending timer and aborts the previous request, so only the latest input can update state. The other half is the return value: an answer counts only for the name it was asked for, so the UI shows "checking" from the first new keystroke instead of a stale "available". `check` must be stable (memoised or defined outside the component), or the effect restarts every render. With `react-hook-form`, feed it `useWatch({ control, name: 'username' })` and surface "taken" through `setError`. Effect races are covered in the async patterns and races topic.

### Problem 3: Keyboard-safe bottom sheet with an input

A product team wants a bottom sheet with a comment input. On Android the keyboard covers the input; on iOS the sheet jumps when the keyboard opens. Outline the approach.

#### Solution

1. Use a sheet that is keyboard-aware: a native `formSheet` presentation from the navigation stack (which the system moves with the keyboard on iOS) or a gesture-driven sheet library that integrates with `react-native-keyboard-controller`.
2. Inside a custom sheet, drive the sheet's bottom offset from `useReanimatedKeyboardAnimation().height` (or `KeyboardStickyView` for the input row), so it moves frame by frame on the UI thread on both platforms instead of jumping after an event.
3. Make sure Android is edge-to-edge aware: do not rely on `adjustResize`; let the library apply IME insets.
4. Keep the input uncontrolled or lightly controlled, so typing does not re-render the sheet's animated tree.
5. Handle dismissal: dragging the sheet down should blur the input first, and the hardware back button should close the keyboard before the sheet.
6. Test on a small Android phone with a large font scale and on an iPhone with a hardware keyboard connected (the software keyboard does not appear, and the layout must not reserve space for it).

## Recap

- `TextInput` wraps a native field that owns the text; controlled inputs round-trip every keystroke through JS and can flicker when you transform the value.
- Prefer uncontrolled inputs or `react-hook-form` (per-field subscriptions via `useController`) for forms; control a field when UI depends on it live.
- One zod schema gives runtime validation and the form type; `zodResolver` connects it, `mode: 'onTouched'` gives friendly timing, `setError` maps server errors.
- Focus chains: refs, `returnKeyType="next"`, `submitBehavior="submit"`; `blurOnSubmit` was removed in React Native 0.89.
- Never declare components inside components: the input remounts and the keyboard closes.
- iOS overlays the keyboard; Android edge-to-edge apps must apply IME insets; `KeyboardAvoidingView` is fragile.
- `react-native-keyboard-controller` (with `KeyboardProvider` and Reanimated) gives per-frame keyboard values and `KeyboardAwareScrollView`, `KeyboardStickyView`, `KeyboardToolbar`; React Native 0.88 deprecated `InputAccessoryView` in its favour.
- `keyboardShouldPersistTaps="handled"` on scroll containers with forms.
- Autofill hints (`autoComplete`, `textContentType`) and accessible labels and errors are part of a senior answer, not extras.
