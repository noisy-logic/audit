import type { LinkCardProps } from "@audit/component-sdk/web"

/** A link to https://hello.example/greetings/<name>, as a card naming the person. */
export const GreetingCard = (props: LinkCardProps) => {
  const name = () => decodeURIComponent(new URL(props.url).pathname.split("/")[2] ?? "")
  return (
    <a href={props.url} class="x:flex x:flex-col x:gap-1" rel="noreferrer" target="_blank">
      <strong>Hello, {name()}!</strong>
      <span class="x:text-sm">{props.url}</span>
    </a>
  )
}
