/**
 * What the calendar's notifications say, in the recipient's language (English when the app has
 * none of theirs). The title is the event's own; these are the bodies.
 */

type Locale = "en" | "es" | "pt-BR"

const WORDS: Readonly<
  Record<Locale, Readonly<Record<"invited" | "changed" | "reminder", string>>>
> = {
  en: {
    invited: "You are invited: {title}",
    changed: "An event you were invited to changed",
    reminder: "Starts at {time} (UTC)",
  },
  es: {
    invited: "Te invitaron: {title}",
    changed: "Cambió un evento al que te invitaron",
    reminder: "Empieza a las {time} (UTC)",
  },
  "pt-BR": {
    invited: "Você foi convidado: {title}",
    changed: "Um evento para o qual você foi convidado mudou",
    reminder: "Começa às {time} (UTC)",
  },
}

const localeOf = (locale: string | undefined): Locale =>
  locale === "es" || locale?.startsWith("es-") === true
    ? "es"
    : locale === "pt-BR" || locale === "pt" || locale?.startsWith("pt-") === true
      ? "pt-BR"
      : "en"

/** A notification body for the person's locale. */
export const notificationBody = (
  locale: string | undefined,
  what: "invited" | "changed" | "reminder",
  startsAt?: Date,
  title = "",
): string =>
  WORDS[localeOf(locale)][what]
    .replace(
      "{time}",
      startsAt === undefined ? "" : startsAt.toISOString().slice(0, 16).replace("T", " "),
    )
    .replace("{title}", title)

/** A notification title as the host takes it: one line of at most 200 characters. */
export const notificationTitle = (title: string): string =>
  title.replace(/\s+/g, " ").trim().slice(0, 200) || "Event"
