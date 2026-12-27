/**
 * The probe's web module, for the server's tests: plain browser code with a part loaded on demand,
 * so its package holds a web bundle and a chunk beside it. Its texts make the bundle large enough
 * (over 1 KB) for the server to keep a compressed copy.
 */
const texts = {
  en: {
    title: "Probe",
    notes: "Notes kept by the probe component in its own table",
    add: "Add a note to the probe's list",
    added: "The note was added and every open page was told",
    empty: "No notes yet: add the first one above",
    settings: "Probe settings for the whole workspace",
    personal: "Probe settings that only apply to you",
    block: "A probe note block rendered inside a document",
    exploded: "The probe failed on purpose so the host shows its failure panel",
    badge: "Notes waiting for you in the probe",
  },
  "pt-BR": {
    title: "Probe",
    notes: "Notas guardadas pelo componente probe na sua própria tabela",
    add: "Adicionar uma nota à lista do probe",
    added: "A nota foi adicionada e todas as páginas abertas foram avisadas",
    empty: "Nenhuma nota ainda: adicione a primeira acima",
    settings: "Configurações do probe para todo o espaço de trabalho",
    personal: "Configurações do probe que valem só para você",
    block: "Um bloco de nota do probe mostrado dentro de um documento",
    exploded: "O probe falhou de propósito para o host mostrar seu painel de falha",
    badge: "Notas esperando por você no probe",
  },
} as const

export default {
  id: "probe",
  text: (locale: string, key: keyof (typeof texts)["en"]): string =>
    (locale === "pt-BR" ? texts["pt-BR"] : texts.en)[key],
  notePage: () => import("./note-page.ts"),
}
