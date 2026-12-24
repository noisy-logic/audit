/**
 * What components add to the security headers: origins for the directives they may extend, and
 * the browser features their pages need. The header builder refuses the rest itself, even if a
 * manifest that asked for it got past the install check.
 */
import { expect, test } from "bun:test"
import {
  contentSecurityPolicy,
  permissionsPolicy,
} from "../src/presentation/http/middleware/security-headers.ts"

const BASE =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"

test("without components the policy is the app's own", () => {
  expect(contentSecurityPolicy({})).toBe(BASE)
  expect(permissionsPolicy([])).toBe("camera=(), microphone=(), geolocation=(), payment=()")
})

test("https and wss origins are added to the directives components may extend", () => {
  const csp = contentSecurityPolicy({
    "connect-src": ["https://api.example.com", "wss://push.example.com:8443"],
    "frame-src": ["https://*.video.example"],
    "media-src": ["https://media.example"],
  })
  expect(csp).toContain("connect-src 'self' https://api.example.com wss://push.example.com:8443")
  expect(csp).toContain("frame-src 'self' https://*.video.example")
  expect(csp).toContain("media-src 'self' https://media.example")
})

test("script-src, wildcards for every host and other schemes are never added", () => {
  const csp = contentSecurityPolicy({
    "script-src": ["https://cdn.example.com"],
    "connect-src": [
      "https://*",
      "*",
      "http://plain.example",
      "https://*.com",
      "'unsafe-eval'",
      "data:",
    ],
    "default-src": ["https://anything.example"],
  })
  expect(csp).toBe(BASE)
})

test("components may turn on the camera, microphone and screen sharing for the app only", () => {
  expect(permissionsPolicy(["camera", "display-capture", "geolocation"])).toBe(
    "camera=(self), microphone=(), geolocation=(), payment=(), display-capture=(self)",
  )
})
