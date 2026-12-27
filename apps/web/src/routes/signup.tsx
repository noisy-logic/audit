import { createFileRoute } from "@tanstack/solid-router"
import { SignupPage } from "../sign-in.tsx"

export const Route = createFileRoute("/signup")({ component: SignupPage })
