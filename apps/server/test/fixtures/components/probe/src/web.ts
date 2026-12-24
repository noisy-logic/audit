/** The probe's web module: the host loads it; the tests only fetch it. */
export const mount = (element: { textContent: string | null }): void => {
  element.textContent = "probe"
}
