import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { Me } from "@audit/domain/identity/schema"
import { changeLocaleMutation } from "@audit/web-core/locale"

/** Saves the user's language preference and refreshes the session so the UI re-renders. */
export const useChangeLocale = (me: Me) => useMutation(changeLocaleMutation(me, useQueryClient()))
