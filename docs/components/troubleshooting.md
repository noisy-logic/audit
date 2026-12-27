# Troubleshooting

The owner sees why a component did not start in the components list; the server log has the same
text with the component's id. Each heading below is the error as the server writes it (`…` stands
for the names it fills in). A test checks that each of these texts is still in the server's code.

## Installing and starting

### `manifestVersion 1 is no longer supported; move the component to manifestVersion 2 (see docs/components)`

The package was written for the first component API. Move it to version 2: see
[the manifest](manifest.md).

### `Its code does not match its manifest: it …`

The code registered something the manifest does not declare, or the reverse. The rest of the text
says which, for example `registers job nightly, which its manifest does not declare` or
`declares link provider issue but its code does not register it`. Make the two agree.

### `It requires …, which no running component provides`

A service in `requires` has no running provider. The component is _blocked_, not broken: it
starts as soon as the provider runs. Install or turn on the provider.

### `Its alias … is already served by …`

Another running component serves that public path. A path belongs to one component.

### `Its link pattern … is already claimed by …`

Another running component recognises the same addresses. One address must lead to one key, so a
pattern belongs to one component.

### `The server module must default-export defineComponent({ register, activate })`

`src/server.ts` must end with `export default defineComponent({ … })`.

### `register must not be async; start work in activate`

`register` only records handlers. Move anything that awaits into `activate`.

### `… called the host during register; do that in activate`

A read or write in `register`. Move it into `activate`, or into a handler.

### `… took longer than … ms`

A call into the component passed its time limit, such as `activate took longer than 30000 ms`.
`activate` has 30 seconds, a route 30, a link or search answer 2. Start long work in a job instead of waiting for it.

## While it runs

### `Job … is not declared in contributes.jobs`

Declare every job name in the manifest; the same goes for events (`contributes.events.emit`), link
providers (`contributes.links`) and services (`provides`, `requires`).

### `Act through request.person, a delegation or host.self`

A call that changes data got something other than a handle the host made. Pass `person` from the
route, a person from `host.delegations.use`, or `host.self`.

### `The delegation was revoked`

The person withdrew their consent. Stop the work you did for them; `host.delegations.onRevoked`
tells you when it happens.

### `The service … is not available: its provider is not running`

The provider stopped (turned off, updating, failed). Treat the service as gone until it is back.

### `Service … is provided with its version: serviceRef(id, version)`

The provider must give the version it provides; consumers give the id only.

### `Link provider … is not declared in contributes.links`

Declare each provider's id and patterns in the manifest before calling `host.links.provide`.

### A card shows only the address

`resolve` answered `hidden`, left the key out, threw, or took longer than 2 seconds. The log says
`Link resolve for … failed` with the reason. A provider that cannot tell should answer `hidden`.
