/**
 * The app's copies of the modules components share (`SHARED_MODULES` of the SDK). Every one of them
 * is in the app shell already, so sharing them downloads nothing more.
 */
import type { SharedModule } from "@audit/component-sdk/shared"
import * as kitStrings from "@audit/kit/strings"
import * as i18n from "@audit/web-core/i18n"
import * as solidJs from "solid-js"
import * as solidJsStore from "solid-js/store"
import * as solidJsWeb from "solid-js/web"

/** Each shared module by import name; the record type makes a missing or extra one an error. */
export const sharedModules: Readonly<Record<SharedModule, object>> = {
  "solid-js": solidJs,
  "solid-js/web": solidJsWeb,
  "solid-js/store": solidJsStore,
  "@audit/kit/strings": kitStrings,
  "@audit/web-core/i18n": i18n,
}
