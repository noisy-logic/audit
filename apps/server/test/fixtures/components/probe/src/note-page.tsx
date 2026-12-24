import { PageHeader, type ComponentPageProps } from "@audit/component-sdk/web"

export default function NotePage({ params, search }: ComponentPageProps) {
  return (
    <PageHeader
      title={`Note ${params["id"] ?? ""}`}
      description={search.get("from") === null ? "Opened directly" : `From ${search.get("from")}`}
    />
  )
}
