/**
 * The graph's words in English, Spanish and Brazilian Portuguese, in the reader's language
 * (English otherwise).
 */
const en = {
  doc: "Doc",
  task: "Task",
  event: "Event",
  user: "Person",
  channel: "Channel",
  file: "File",
  folder: "Folder",
  tag: "Tag",
  item: "Item",
  link: "{count} link",
  links: "{count} links",
}

export type GraphWords = typeof en

const es: GraphWords = {
  doc: "Documento",
  task: "Tarea",
  event: "Evento",
  user: "Persona",
  channel: "Canal",
  file: "Archivo",
  folder: "Carpeta",
  tag: "Etiqueta",
  item: "Elemento",
  link: "{count} enlace",
  links: "{count} enlaces",
}

const pt: GraphWords = {
  doc: "Documento",
  task: "Tarefa",
  event: "Evento",
  user: "Pessoa",
  channel: "Canal",
  file: "Arquivo",
  folder: "Pasta",
  tag: "Tag",
  item: "Item",
  link: "{count} ligação",
  links: "{count} ligações",
}

/** The words for `locale` (`es`, `pt-BR`, …), English for any other. */
export const graphWords = (locale: string): GraphWords =>
  locale.startsWith("es") ? es : locale.startsWith("pt") ? pt : en
