import { toast } from "sonner"
import { setToaster } from "@audit/web-core/toast"

/** Shows web-core's notices (`@audit/web-core/toast`) with sonner, the app's toast host. */
export const installToaster = (): void =>
  setToaster(({ title, tone, ...options }) => {
    if (tone === "error") toast.error(title, options)
    else if (tone === "success") toast.success(title, options)
    else toast(title, options)
  })
