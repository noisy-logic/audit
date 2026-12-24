---
"@audit/server": minor
---

Adds components: packages the workspace owner installs to extend the app, starting with the ones bundled in the image (`/app/components`). Installing, updating and enabling ask for the owner's password again; uploading packages stays off unless `COMPONENT_UPLOADS=true`, and `COMPONENTS=false` starts the server without any. **An installed component runs with the server's full rights**: install only what you trust as much as the server. Notifications from a component appear in the inbox like the others. See the admin guide's Components page.
