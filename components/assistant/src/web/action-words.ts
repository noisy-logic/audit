/**
 * The words of the assistant's one-shot actions, in English, Spanish and Brazilian Portuguese,
 * picked by `context.messages` in the reader's language. `{name}` marks a value. The actions'
 * own names are in the manifest (`contributes.actions`).
 */
const en = {
  rewrite: "Rewritten",
  shorten: "Shorter",
  fix_grammar: "Spelling and grammar fixed",
  translate: "Translation",
  summarize: "Summary",
  language: "Language",
  english: "English",
  spanish: "Spanish",
  portuguese: "Portuguese (Brazil)",
  nothingToRead: "There is no text to work on yet. Write or select some first.",
  failedOffline: "You are offline. Try again once you are back online.",
  failedBudget:
    "This month's AI budget is used up. It starts again on the 1st; an admin can raise it.",
  failedProvider:
    "The AI provider refused the request. Try again; if it goes on, ask an admin to test the provider.",
  failedUnavailable: "AI is not available for you right now. An admin can tell you why.",
  failedUnreachable:
    "The assistant cannot reach its provider. An admin can check it in Admin, Assistant.",
  failedOther: "Something went wrong. Try again in a moment.",
  drafting: "Drafting a reply…",
  draftEmpty: "There is nothing to reply to yet.",
  askChannel: "Summarize {name}",
  askThread: "Summarize this thread",
  askColumn: "Summarize the column {name}",
  askTriage: "Triage the column {name}",
  askBreakDown: "Break {name} down into subtasks",
  askLinks: "Link unlinked mentions of {name}",
  nothingFound: "Nothing to suggest.",
  askAgenda: "Suggest an agenda for {name}, {when}",
  askPrep: "Prepare me for {name}, {when}",
  askWeek: "Summarize my calendar for {when}",
  askContinue: "Continue writing {name} from where it ends",
  askTasks: "Find the action items in {name} and propose each as a task",
  dayAt: "{day} at {time}",
}

type Word = keyof typeof en

const es: Readonly<Record<Word, string>> = {
  rewrite: "Reescrito",
  shorten: "Más corto",
  fix_grammar: "Ortografía y gramática corregidas",
  translate: "Traducción",
  summarize: "Resumen",
  language: "Idioma",
  english: "Inglés",
  spanish: "Español",
  portuguese: "Portugués (Brasil)",
  nothingToRead: "Todavía no hay texto con el que trabajar. Escribe o selecciona algo primero.",
  failedOffline: "Estás sin conexión. Vuelve a intentarlo cuando vuelvas a estar en línea.",
  failedBudget:
    "El presupuesto de IA de este mes se ha agotado. Vuelve a empezar el día 1; un administrador puede ampliarlo.",
  failedProvider:
    "El proveedor de IA rechazó la solicitud. Vuelve a intentarlo; si sigue pasando, pide a un administrador que pruebe el proveedor.",
  failedUnavailable:
    "La IA no está disponible para ti en este momento. Un administrador puede decirte por qué.",
  failedUnreachable:
    "El asistente no puede comunicarse con su proveedor. Un administrador puede revisarlo en Administración, Asistente.",
  failedOther: "Algo salió mal. Vuelve a intentarlo en un momento.",
  drafting: "Redactando una respuesta…",
  draftEmpty: "Todavía no hay nada a lo que responder.",
  askChannel: "Resume {name}",
  askThread: "Resume este hilo",
  askColumn: "Resume la columna {name}",
  askTriage: "Clasifica la columna {name}",
  askBreakDown: "Divide {name} en subtareas",
  askLinks: "Enlaza las menciones sin enlace de {name}",
  nothingFound: "No hay nada que sugerir.",
  askAgenda: "Sugiere un orden del día para {name}, {when}",
  askPrep: "Prepárame para {name}, {when}",
  askWeek: "Resume mi calendario: {when}",
  askContinue: "Sigue escribiendo {name} desde donde termina",
  askTasks: "Busca las tareas pendientes en {name} y propón cada una como tarea",
  dayAt: "{day} a las {time}",
}

const pt: Readonly<Record<Word, string>> = {
  rewrite: "Reescrito",
  shorten: "Mais curto",
  fix_grammar: "Ortografia e gramática corrigidas",
  translate: "Tradução",
  summarize: "Resumo",
  language: "Idioma",
  english: "Inglês",
  spanish: "Espanhol",
  portuguese: "Português (Brasil)",
  nothingToRead: "Ainda não há texto para trabalhar. Escreva ou selecione algo primeiro.",
  failedOffline: "Você está offline. Tente de novo quando estiver online.",
  failedBudget:
    "O orçamento de IA deste mês acabou. Ele recomeça no dia 1º; um administrador pode aumentá-lo.",
  failedProvider:
    "O provedor de IA recusou o pedido. Tente de novo; se continuar, peça a um administrador para testar o provedor.",
  failedUnavailable:
    "A IA não está disponível para você agora. Um administrador pode dizer por quê.",
  failedUnreachable:
    "O assistente não consegue falar com o provedor. Um administrador pode verificar em Administração, Assistente.",
  failedOther: "Algo deu errado. Tente de novo em instantes.",
  drafting: "Rascunhando uma resposta…",
  draftEmpty: "Ainda não há nada a responder.",
  askChannel: "Resuma {name}",
  askThread: "Resuma esta conversa",
  askColumn: "Resuma a coluna {name}",
  askTriage: "Faça a triagem da coluna {name}",
  askBreakDown: "Divida {name} em subtarefas",
  askLinks: "Vincule as menções sem link de {name}",
  nothingFound: "Nada a sugerir.",
  askAgenda: "Sugira uma pauta para {name}, {when}",
  askPrep: "Prepare-me para {name}, {when}",
  askWeek: "Resuma minha agenda: {when}",
  askContinue: "Continue escrevendo {name} de onde ele termina",
  askTasks: "Encontre os itens de ação em {name} e proponha cada um como tarefa",
  dayAt: "{day} às {time}",
}

export type ActionWord = Word

export const actionWords = { en, es, "pt-BR": pt }
