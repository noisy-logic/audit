---
"@audit/server": minor
---

Session cookies are now signed tokens bound to the browser's network and user agent, so a cookie copied to another device is refused. Moving to another network or updating the browser keeps you signed in. Revoking a session still takes effect at once. **Everyone has to sign in again once after this upgrade.**
