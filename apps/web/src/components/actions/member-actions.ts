import { useLingui } from "@lingui/react/macro"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Copy,
  KeyRound,
  LogOut,
  MessageSquare,
  Shield,
  ShieldOff,
  ShieldCheck,
  Trash2,
  UserCog,
  Link2,
} from "lucide-react"
import { toast } from "sonner"
import type { UserId } from "@audit/domain/ids"
import type { ChangeRoleInput } from "@audit/domain/identity/schema"
import type { WorkspaceRole } from "@audit/domain/roles"
import { callApi } from "@audit/web-core/api"
import { keys, sessionQuery } from "@audit/web-core/queries"
import type { ActionGroup, EntityTarget } from "./types.ts"
import { useCopyText, useGo, useRunAction } from "./shared.ts"

type MemberTarget = Extract<EntityTarget, { kind: "member" }>

export const useMemberActions = (target: MemberTarget | null): ReadonlyArray<ActionGroup> => {
  const { t } = useLingui()
  const go = useGo()
  const copy = useCopyText()
  const queryClient = useQueryClient()
  const me = useQuery(sessionQuery)
  const run = useRunAction(() => queryClient.invalidateQueries({ queryKey: keys.members }))
  if (target === null) return []
  const { member } = target
  const userId = member.userId as UserId
  const isAdmin = me.data?.role === "owner" || me.data?.role === "admin"
  const isOwner = me.data?.role === "owner"
  const deactivated = member.deactivatedAt !== null
  // The owner changes only through an ownership transfer, never from these actions.
  const manageable = member.role !== "owner"

  const roleLabel: Record<ChangeRoleInput["role"], string> = {
    admin: t`Admin`,
    member: t`Member`,
    guest: t`Guest`,
  }
  const roleChoice = (role: ChangeRoleInput["role"], current: WorkspaceRole) => ({
    id: `role-${role}`,
    label: roleLabel[role],
    disabled: current === role,
    disabledReason: current === role ? t`Current` : undefined,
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
      run.mutate(() => callApi((api) => api.members.changeRole({ payload: { userId, role } })), {
        onSuccess: () =>
          toast.success(t`Role of ${member.displayName} changed to ${roleLabel[role]}`),
      }),
  })

  const admin: ReadonlyArray<ActionGroup[number]> =
    isAdmin && manageable
      ? [
          {
            id: "change-role",
            label: t`Change role`,
            icon: Shield,
            children: (["admin", "member", "guest"] as const).map((role) =>
              roleChoice(role, member.role),
            ),
          },
          {
            id: "deactivate",
            label: deactivated ? t`Reactivate` : t`Deactivate`,
            icon: deactivated ? ShieldCheck : ShieldOff,
            variant: deactivated ? "default" : "destructive",
            confirm: deactivated
              ? undefined
              : {
                  title: t`Deactivate ${member.displayName}?`,
                  description: t`They lose access until reactivated.`,
                  confirmLabel: t`Deactivate`,
                },
            run: () =>
              run.mutate(() =>
                deactivated
                  ? callApi((api) => api.members.reactivate({ params: { userId } }))
                  : callApi((api) => api.members.deactivate({ params: { userId } })),
              ),
          },
          {
            id: "revoke-sessions",
            label: t`Sign out everywhere`,
            icon: LogOut,
            run: () =>
              run.mutate(
                () => callApi((api) => api.members.revokeSessions({ params: { userId } })),
                {
                  onSuccess: () => toast.success(t`Sessions revoked`),
                },
              ),
          },
          {
            id: "reset-2fa",
            label: t`Reset two-factor`,
            icon: KeyRound,
            disabled: !member.twoFactorEnabled,
            disabledReason: member.twoFactorEnabled ? undefined : t`Two-factor is not enabled`,
            confirm: {
              title: t`Reset two-factor for ${member.displayName}?`,
              description: t`They will set up two-factor again on next sign-in.`,
              confirmLabel: t`Reset`,
            },
            run: () =>
              run.mutate(
                () => callApi((api) => api.members.resetTwoFactor({ params: { userId } })),
                {
                  onSuccess: () => toast.success(t`Two-factor reset`),
                },
              ),
          },
          {
            id: "reset-link",
            label: t`Create password reset link`,
            icon: Link2,
            run: () =>
              run.mutate(async () => {
                const issued = await callApi((api) =>
                  api.members.passwordResetLink({ params: { userId } }),
                )
                if (issued._tag === "Link") target.onResetLink?.(issued.url)
                else toast.success(t`Password reset link emailed to ${member.displayName}`)
              }),
          },
          { id: "open-channel", label: t`Open private channel`, run: target.onOpenChannel },
          { id: "open-notes", label: t`Open personal notes`, run: target.onOpenNotes },
        ]
      : []

  const owner: ReadonlyArray<ActionGroup[number]> =
    isOwner && manageable
      ? [
          {
            id: "transfer",
            label: t`Transfer ownership`,
            icon: UserCog,
            confirm: {
              title: t`Transfer ownership to ${member.displayName}?`,
              description: t`You become an admin. This cannot be undone without the new owner.`,
              confirmLabel: t`Transfer`,
            },
            run: () =>
              run.mutate(
                () => callApi((api) => api.people.transferOwnership({ params: { userId } })),
                {
                  onSuccess: () => {
                    void queryClient.invalidateQueries({ queryKey: keys.session })
                    toast.success(t`Ownership transferred`)
                  },
                },
              ),
          },
          {
            id: "delete-member",
            label: t`Delete member`,
            icon: Trash2,
            variant: "destructive",
            confirm: {
              title: t`Delete ${member.displayName}?`,
              description: t`Their account and access are removed.`,
              confirmLabel: t`Delete`,
            },
            run: () =>
              run.mutate(() => callApi((api) => api.people.deleteMember({ params: { userId } })), {
                onSuccess: () => toast.success(t`Member removed`),
              }),
          },
        ]
      : []

  return [
    [
      {
        id: "message",
        label: t`Message`,
        icon: MessageSquare,
        run: () => go(`/dm/${member.userId}`),
      },
      {
        id: "copy-email",
        label: t`Copy email`,
        icon: Copy,
        run: () => copy(member.email, t`Email copied`),
      },
    ],
    ...(admin.length > 0 ? [admin] : []),
    ...(owner.length > 0 ? [owner] : []),
  ]
}
