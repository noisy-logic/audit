import { createFileRoute } from "@tanstack/solid-router"
import { ForgotPasswordPage } from "../sign-in.tsx"

export const Route = createFileRoute("/forgot-password")({ component: ForgotPasswordPage })
