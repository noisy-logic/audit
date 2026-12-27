/** Handlers for the `auth`, `authSession`, `authAdmin` and `identityLinks` API groups. */
import {
  listOwnSessions,
  ownSecurity,
  resetPassword,
  revokeOtherSessions,
  revokeOwnSession,
  signOut,
} from "@audit/application/auth/account"
import {
  confirmIdentityLink,
  confirmOwnIdentityLink,
  linkIdentity,
  listIdentityLinks,
  listOwnIdentityLinks,
  removeOwnIdentityLink,
  unlinkIdentity,
} from "@audit/application/auth/links"
import { reauthenticate } from "@audit/application/auth/reauth"
import {
  confirmContinue,
  declineContinue,
  showContinue,
  startRedirect,
} from "@audit/application/auth/redirect"
import {
  describeSignIn,
  passkeyOptions,
  requestPasswordReset,
  signInSecondFactor,
  signInWithCredentials,
  signInWithPasskey,
} from "@audit/application/auth/sign-in"
import {
  activateProvider,
  checkConnection,
  linkOwnerFromTest,
  authOverview,
  dryRun,
  saveProviderSettings,
  testSignIn,
} from "@audit/application/auth/switching"
import { Sessions } from "@audit/application/identity/sessions"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import { HttpExchange, reauthProof, withCookies } from "../contract/exchange.ts"
import type { HandlerServices } from "../services.ts"

/** The request a provider acts for: the browser's session headers. */
const providerRequest = Effect.map(Effect.service(HttpExchange), (exchange) => ({
  headers: exchange.headers,
}))

export const authHandlers: GroupHandlers<"auth", HandlerServices> = {
  provider: () => describeSignIn,
  signIn: ({ payload }) =>
    providerRequest.pipe(
      Effect.flatMap((request) => signInWithCredentials(payload, request)),
      Effect.flatMap(withCookies),
    ),
  secondFactor: ({ payload }) =>
    providerRequest.pipe(
      Effect.flatMap((request) => signInSecondFactor(payload, request)),
      Effect.flatMap(withCookies),
    ),
  passkeyOptions: () =>
    providerRequest.pipe(Effect.flatMap(passkeyOptions), Effect.flatMap(withCookies)),
  passkey: ({ payload }) =>
    providerRequest.pipe(
      Effect.flatMap((request) => signInWithPasskey(payload, request)),
      Effect.flatMap(withCookies),
    ),
  redirectStart: ({ payload }) =>
    Effect.gen(function* () {
      const request = yield* providerRequest
      // Sign-in needs no session; reauthentication and tests belong to the one the browser has.
      const session = yield* (yield* Sessions).resolve(request.headers).pipe(Effect.option)
      const owner =
        session._tag === "None"
          ? null
          : {
              userId: session.value.actor.userId,
              sessionId: session.value.sessionId,
              role: session.value.actor.role,
            }
      return yield* withCookies(yield* startRedirect(payload, request, owner))
    }),
  redirectContinueShow: () => Effect.flatMap(providerRequest, showContinue),
  redirectContinue: () =>
    providerRequest.pipe(Effect.flatMap(confirmContinue), Effect.flatMap(withCookies)),
  redirectContinueDecline: () => Effect.flatMap(declineContinue, withCookies),
  signOut: () =>
    providerRequest.pipe(
      Effect.flatMap((request) => signOut(request.headers)),
      Effect.flatMap(withCookies),
    ),
  requestPasswordReset: ({ payload }) =>
    providerRequest.pipe(Effect.flatMap((request) => requestPasswordReset(payload.email, request))),
  resetPassword: ({ payload }) =>
    providerRequest.pipe(Effect.flatMap((request) => resetPassword(payload, request))),
}

export const authSessionHandlers: GroupHandlers<"authSession", HandlerServices> = {
  sessions: () => listOwnSessions,
  revokeSession: ({ params }) =>
    revokeOwnSession(params.sessionId).pipe(Effect.flatMap(withCookies)),
  revokeOtherSessions: () => revokeOtherSessions,
  security: () => ownSecurity,
  identities: () => listOwnIdentityLinks,
  confirmIdentity: ({ params }) => confirmOwnIdentityLink.execute(params.linkId),
  removeIdentity: ({ params }) => removeOwnIdentityLink.execute(params.linkId),
  reauthenticate: ({ payload }) => reauthenticate(payload),
}

export const authAdminHandlers: GroupHandlers<"authAdmin", HandlerServices> = {
  overview: () => authOverview,
  saveSettings: ({ params, payload }) =>
    Effect.flatMap(reauthProof, (proof) =>
      saveProviderSettings.execute({ provider: params.providerId, update: payload, proof }),
    ),
  test: ({ params, payload }) =>
    Effect.flatMap(providerRequest, (request) => testSignIn(params.providerId, payload, request)),
  check: ({ params }) => checkConnection(params.providerId),
  dryRun: ({ params }) => dryRun(params.providerId),
  linkOwner: ({ params }) =>
    Effect.flatMap(reauthProof, (proof) =>
      linkOwnerFromTest.execute({ provider: params.providerId, proof }),
    ),
  activate: ({ params, payload }) =>
    Effect.flatMap(reauthProof, (proof) =>
      activateProvider.execute({ provider: params.providerId, digest: payload.digest, proof }),
    ),
}

export const identityLinksHandlers: GroupHandlers<"identityLinks", HandlerServices> = {
  list: ({ params }) => listIdentityLinks(params.userId),
  link: ({ params, payload }) =>
    Effect.flatMap(reauthProof, (proof) =>
      linkIdentity.execute({ userId: params.userId, link: payload, proof }),
    ),
  unlink: ({ params }) =>
    Effect.flatMap(reauthProof, (proof) =>
      unlinkIdentity.execute({ userId: params.userId, linkId: params.linkId, proof }),
    ),
  confirm: ({ params }) =>
    Effect.flatMap(reauthProof, (proof) =>
      confirmIdentityLink.execute({ userId: params.userId, linkId: params.linkId, proof }),
    ),
}
