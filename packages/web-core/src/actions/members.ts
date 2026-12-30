import { t } from "@lingui/core/macro"
import type { UserId } from "@audit/domain/ids"
import type { ChangeRoleInput, Me } from "@audit/domain/identity/schema"
import type { WorkspaceRole } from "@audit/domain/roles"
import { callApi } from "../api.ts"
import { withProof } from "../reauth.ts"
import { keys } from "../queries.ts"
import { type ActionContext, copyText, done, go, runAction } from "./run.ts"
import type { ActionGroup, EntityAction, TargetOf } from "./types.ts"

type ChangeableRole = ChangeRoleInput["role"]

export const memberActions = (
  context: ActionContext,
  target: TargetOf<"member">,
  me: Me | undefined,
): ReadonlyArray<ActionGroup> => {
  const { queryClient } = context
  const { member } = target
  const userId = member.userId as UserId
  const isAdmin = me?.role === "owner" || me?.role === "admin"
  const isOwner = me?.role === "owner"
  const deactivated = member.deactivatedAt !== null
  // The owner changes only through an ownership transfer, never from these actions.
  const manageable = member.role !== "owner"
  // As the server guards role, deactivation and sign-in resets: never on one's own account, and
  // only the owner manages an admin.
  const outranked = member.userId !== me?.userId && (member.role !== "admin" || isOwner)
  const guarded = ["change-role", "deactivate", "reset-2fa", "reset-link"]
  const invalidate = () => queryClient.invalidateQueries({ queryKey: keys.members })

  const roleLabel: Record<ChangeableRole, string> = {
    admin: t`Admin`,
    member: t`Member`,
    guest: t`Guest`,
  }
  const roleChoice = (role: ChangeableRole, current: WorkspaceRole): EntityAction => ({
    id: `role-${role}`,
    label: roleLabel[role],
    disabled: current === role,
    // Admins manage people and settings: promoting someone is confirmed, the rest applies at once.
    confirm:
      role === "admin"
        ? {
            title: t`Make ${member.displayName} an admin?`,
            description: t`Admins manage members, invites and workspace settings, and can read private channels for moderation.`,
            confirmLabel: t`Make admin`,
          }
        : undefined,
    run: () =>
      runAction(
        () =>
          withProof("roles.manage", (headers) =>
            callApi(
              (api) => api.members.changeRole({ payload: { userId, role } }),
              undefined,
              headers,
            ),
          ),
        {
          invalidate,
          after: () => done(t`Role of ${member.displayName} changed to ${roleLabel[role]}`),
        },
      ),
  })

  const admin: ReadonlyArray<EntityAction> =
    isAdmin && manageable
      ? (
          [
            {
              id: "change-role",
              label: t`Change role`,
              icon: "shield",
              // A menu draws these as a choice, the current one checked (its `disabled`).
              children: (["admin", "member", "guest"] as const).map((role) =>
                roleChoice(role, member.role),
              ),
            },
            {
              id: "deactivate",
              label: deactivated ? t`Reactivate` : t`Deactivate`,
              icon: deactivated ? "shield-check" : "shield-off",
              variant: deactivated ? "default" : "destructive",
              confirm: deactivated
                ? undefined
                : {
                    title: t`Deactivate ${member.displayName}?`,
                    description: t`They lose access until reactivated.`,
                    confirmLabel: t`Deactivate`,
                  },
              run: () =>
                runAction(
                  () =>
                    deactivated
                      ? callApi((api) => api.members.reactivate({ params: { userId } }))
                      : callApi((api) => api.members.deactivate({ params: { userId } })),
                  { invalidate },
                ),
            },
            {
              id: "revoke-sessions",
              label: t`Sign out everywhere`,
              icon: "log-out",
              run: () =>
                runAction(
                  () => callApi((api) => api.members.revokeSessions({ params: { userId } })),
                  { invalidate, after: () => done(t`Sessions revoked`) },
                ),
            },
            {
              id: "reset-2fa",
              label: t`Reset two-factor`,
              icon: "key-round",
              disabled: !member.twoFactorEnabled,
              disabledReason: member.twoFactorEnabled ? undefined : t`Two-factor is not enabled`,
              confirm: {
                title: t`Reset two-factor for ${member.displayName}?`,
                description: t`They will set up two-factor again on next sign-in.`,
                confirmLabel: t`Reset`,
              },
              run: () =>
                runAction(
                  () => callApi((api) => api.members.resetTwoFactor({ params: { userId } })),
                  { invalidate, after: () => done(t`Two-factor reset`) },
                ),
            },
            {
              id: "reset-link",
              label: t`Create password reset link`,
              icon: "link-2",
              run: () =>
                runAction(
                  async () => {
                    const issued = await callApi((api) =>
                      api.members.passwordResetLink({ params: { userId } }),
                    )
                    if (issued._tag === "Link") target.onResetLink?.(issued.url)
                    else done(t`Password reset link emailed to ${member.displayName}`)
                  },
                  { invalidate },
                ),
            },
            { id: "open-channel", label: t`Open private channel`, run: target.onOpenChannel },
            { id: "open-notes", label: t`Open personal notes`, run: target.onOpenNotes },
          ] satisfies ReadonlyArray<EntityAction>
        ).filter((action) => outranked || !guarded.includes(action.id))
      : []

  const owner: ReadonlyArray<EntityAction> =
    isOwner && manageable
      ? [
          {
            id: "transfer",
            label: t`Transfer ownership`,
            icon: "user-cog",
            confirm: {
              title: t`Transfer ownership to ${member.displayName}?`,
              description: t`You become an admin. This cannot be undone without the new owner.`,
              confirmLabel: t`Transfer`,
            },
            run: () =>
              runAction(
                () =>
                  withProof("roles.manage", (headers) =>
                    callApi(
                      (api) => api.people.transferOwnership({ params: { userId } }),
                      undefined,
                      headers,
                    ),
                  ),
                {
                  invalidate,
                  after: () => {
                    void queryClient.invalidateQueries({ queryKey: keys.session })
                    done(t`Ownership transferred`)
                  },
                },
              ),
          },
          {
            id: "delete-member",
            label: t`Delete member`,
            icon: "trash-2",
            variant: "destructive",
            confirm: {
              title: t`Delete ${member.displayName}?`,
              description: t`Their account and access are removed.`,
              confirmLabel: t`Delete`,
            },
            run: () =>
              runAction(() => callApi((api) => api.people.deleteMember({ params: { userId } })), {
                invalidate,
                after: () => done(t`Member removed`),
              }),
          },
        ]
      : []

  return [
    [
      {
        id: "message",
        label: t`Message`,
        icon: "message-square",
        run: () => go(context, `/dm/${member.userId}`),
      },
      {
        id: "copy-email",
        label: t`Copy email`,
        icon: "copy",
        run: () => copyText(member.email, t`Email copied`),
      },
    ],
    ...(admin.length > 0 ? [admin] : []),
    ...(owner.length > 0 ? [owner] : []),
  ]
}
