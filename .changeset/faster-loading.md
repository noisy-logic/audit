---
"@audit/server": minor
"@audit/web": minor
---

Pages load faster. The server compresses what it sends: the web app's files once at build time
(brotli and gzip), component files on first request, and larger API responses on the fly; see
"Compression" in the configuration reference.
