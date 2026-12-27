import { defineConfig } from "vitepress"

export default defineConfig({
  title: "audit",
  description:
    "Documentation for audit: projects, docs, chat, calendar and an AI assistant on one Postgres database.",
  cleanUrls: true,
  lastUpdated: false,
  themeConfig: {
    nav: [
      { text: "Install", link: "/install/docker" },
      { text: "Configuration", link: "/configuration" },
      { text: "Admin", link: "/admin/" },
      { text: "User guide", link: "/user/projects-and-board" },
      { text: "Security", link: "/security" },
      { text: "Operations", link: "/operations/backups-and-upgrades" },
      { text: "API", link: "/api/" },
    ],
    sidebar: [
      { text: "Introduction", link: "/" },
      {
        text: "Install",
        items: [
          { text: "Docker Compose", link: "/install/docker" },
          { text: "Coolify", link: "/install/coolify" },
        ],
      },
      { text: "Configuration reference", link: "/configuration" },
      {
        text: "Admin guide",
        items: [
          { text: "Admin console", link: "/admin/" },
          { text: "Components", link: "/admin/components" },
          { text: "Sign-in", link: "/admin/sign-in" },
          { text: "Calendar", link: "/admin/calendar" },
          { text: "AI assistant", link: "/admin/assistant" },
          { text: "Graph", link: "/admin/graph" },
          { text: "GitHub", link: "/admin/github" },
        ],
      },
      {
        text: "User guide",
        items: [
          { text: "Home", link: "/user/home" },
          { text: "Projects and board", link: "/user/projects-and-board" },
          { text: "Docs", link: "/user/docs" },
          { text: "Markdown dialect", link: "/user/markdown" },
          { text: "Chat", link: "/user/chat" },
          { text: "Calendar", link: "/user/calendar" },
          { text: "Graph", link: "/user/graph" },
          { text: "Inbox", link: "/user/inbox" },
          { text: "Search and palette", link: "/user/search" },
          { text: "AI assistant", link: "/user/assistant" },
          { text: "Mail", link: "/user/mail" },
          { text: "GitHub", link: "/user/github" },
        ],
      },
      {
        text: "Developers",
        items: [
          { text: "Writing a component", link: "/components/" },
          { text: "Example: Calendar", link: "/components/calendar" },
          { text: "Example: Assistant", link: "/components/assistant" },
          { text: "Example: Graph", link: "/components/graph" },
          { text: "Interface kit", link: "/components/kit" },
        ],
      },
      { text: "Security model", link: "/security" },
      {
        text: "Operations",
        items: [
          { text: "Backups and upgrades", link: "/operations/backups-and-upgrades" },
          { text: "Upgrade from 2.x to 3", link: "/operations/upgrade-to-3" },
          { text: "Capacity", link: "/operations/capacity" },
        ],
      },
      {
        text: "API reference",
        items: [
          { text: "Overview", link: "/api/" },
          { text: "Endpoint table", link: "/api/endpoints" },
        ],
      },
      {
        text: "Decisions",
        items: [
          { text: "0001 Bun dependency check", link: "/decisions/0001-bun-dependency-check" },
          {
            text: "0002 Hono and a layered architecture",
            link: "/decisions/0002-hono-layered-architecture",
          },
          {
            text: "0003 Admins read private channels, never DMs",
            link: "/decisions/0003-admin-access-to-dms",
          },
          {
            text: "0004 Components: trusted packages",
            link: "/decisions/0004-components",
          },
          {
            text: "0005 The interface is rebuilt with SolidJS",
            link: "/decisions/0005-interface-rebuild",
          },
        ],
      },
    ],
    search: { provider: "local" },
    footer: { message: "Apache-2.0", copyright: "audit" },
  },
})
