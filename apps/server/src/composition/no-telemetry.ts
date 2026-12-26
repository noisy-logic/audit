/**
 * Imported first by every entry point: no dependency may report usage to a host other than ours.
 * `@openuidev/lang-core` (generated answers) honours both variables; its runtime telemetry is
 * opt-in anyway, and these make sure an inherited opt-in cannot turn it on.
 */
process.env.OPENUI_TELEMETRY_DISABLED = "1"
process.env.DO_NOT_TRACK = "1"
