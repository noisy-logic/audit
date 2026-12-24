declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /**
     * The page fills the whole content area edge to edge: `main` drops its padding (it keeps
     * only the room for the phone tab bar), so the route lays out its own panes. Set it on a
     * layout route and every page below it inherits it.
     */
    fullBleed?: boolean
  }
}

export {}
