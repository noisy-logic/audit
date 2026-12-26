/**
 * Imported before `@openuidev/react-lang`: in development that package mounts its devtools widget
 * unless this flag is already set. The widget is never wanted (and the bundler aliases its package
 * to `devtools-stub.ts`, so it cannot load even without this flag).
 */
Reflect.set(globalThis, Symbol.for("openui.devtools.autoMount"), true)
